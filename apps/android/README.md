# josh-os for Android

The phone's side of josh-os. It does three things:

1. **Shows josh-os**, full screen. The whole screen is the web app in a WebView, so anything
   you change in `apps/web` reaches the phone when the server is deployed. No new app needed.
2. **Tells josh-os what the phone sees**: notifications and text messages go to the inbox.
3. **Does what josh-os asks**: send a reply you approved, send a text, clear a notification
   you dealt with elsewhere, and buzz for the rare thing an AI judged urgent. That alert is
   the only time the app makes a sound.

How the phone and the server talk is written down in [`docs/phone.md`](../../docs/phone.md).
See [Google Messages](../../docs/google-messages.md) for private bridge pairing and direct RCS.

The first time it opens, it shows one button for each thing Android
will not hand over without a yes (seeing notifications, texts, alerts, staying connected).
Each button disappears once granted, and the screen with the last one. After that you sign
in to josh-os on the page as usual, and the phone pairs itself a second later.

## Linked Google Messages chats

Version 0.2.11 adds three Android features to the hosted chat page. The native notification
listener still handles Messages notifications independently.

- **Voice messages** use the WebView's `MediaRecorder`. Android asks for microphone access
  when the page first requests audio. Denying it leaves the rest of the app usable. Both
  the top page and requesting frame must belong to the configured HTTPS origin. The debug
  build uses the fixed `http://localhost:4477` secure context.
- **Attachments** use Android's file picker. An image capture input can go directly to the
  camera app. As with other uploads, photos taken this way stay in the gallery.
- **Save** opens Android's system document dialog for downloads from `/api/gm/media?…`.
  The page should use a download link or serve the file as an attachment. Inline images,
  audio and video can still play in the page. After you choose a destination, the app
  streams the file with the WebView session cookie. It refuses redirects and keeps no
  download queue. If Android closes the app during a save, retry from the chat.

## What Android filters before sync

The separate hosted Google Messages connector receives unfiltered data from
Google. The following protections apply to the native phone sync only.

Before anything is saved or sent, the app drops:

- everything from banking, payment, password-manager and authenticator apps,
- anything that looks like a login or verification code, in notifications and in texts
  (old texts too),
- anything Android marks secret, or has already blanked out itself,
- noise: music players, downloads, ongoing calls, system notices, group summaries, and the
  app's own alert.

Dropped things are not mentioned to the server in any way. The rules are in one file,
`Privacy.kt`, and are tested with realistic samples in `PrivacyTest.kt`. If something gets
through that should not, add it to the test first, then fix the rule.

## Build and install

You need Java 17 and the Android SDK (platform 36). Nothing else: the Gradle wrapper in
this folder downloads the rest.

```sh
cd apps/android

./gradlew testDebugUnitTest     # the tests (they run on this computer, no phone needed)
./gradlew installDebug          # build the test version and put it on the plugged-in phone
```

### Internet updates

For an existing Pixel install, open `/phone-update` on your own HTTPS server
in Chrome on the phone. Sign in if needed, download the signed APK and open it.
If prompted, temporarily allow Chrome to install apps from this source. Choose **Update**
for the existing Josh OS app. Cancel if Android offers a fresh install or reports a
signer mismatch. Keep Play Protect on. Revoke Chrome’s temporary access under
**Settings → Apps → Special app access → Install unknown apps**.

Open Josh OS. The Beeper read prompt is separate. To opt in, tap **Enable updates**,
then enable **Allow from this source** specifically for Josh OS and go back. This
is Android’s per-app install access. Josh OS only requests a newer, same-signer
copy of itself. Long-press the launcher icon → **App updates** to retry or turn
it off, and revoke that source access in Settings. The app still works without
opting in. Use the signed-in page for manual updates.

Updates work on mobile data or Wi-Fi with debugging off. The app waits until it is in
the background. Android may require confirmation, delay a background install or block
one under device policy. Tap the quiet confirmation notification if it appears.
If you dismiss or decline it, long-press → **App updates → Check again** and leave the
app in the background. If necessary, open Josh OS to restore the paired connection.
Never uninstall or bypass an Android security block.

For a native release, increase both Android versions, test and land the changes on
`origin/main`. From a clean checkout on the configured signing computer run

```sh
pnpm phone --publish    # test, sign locally, validate, publish and hash the download
pnpm phone --status     # latest version and paired app reports, including opt-in
pnpm phone --verify     # require a matching report from the last five minutes
```

With several reports, set `JOSH_OS_DEVICE` to the device identifier printed by status.
Verification compares version, code and SHA-256 of the installed APK. This is a paired
app report, not hardware attestation. A successful upload does not prove installation.
Web-only deployments need none of these steps.

Set `JOSH_OS_LIVE` to your own HTTPS origin or use the desktop origin file.
Set `JOSH_OS_APK_SHA256` to the trusted Android signing certificate’s SHA-256 digest
in lowercase hex without separators. Keep the Android keystore local.
The publisher checks the certificate
pin with Android SDK build-tools 36.0.0. Its separate Ed25519 private key lives in
`~/.config/josh-os/phone-publisher.pem` (mode 600). Set the server variable
`JOSH_OS_PHONE_PUBLIC_KEY` to the matching multiline Ed25519 public PEM. Without it,
the server rejects publishing and administrative reports.
To replace that publishing credential, generate a new Ed25519 key locally, deploy the
new public key in the update service and keep the Android signing key unchanged.
The server stores only the latest release, up to 16 MiB. A published version code is
immutable. See the [protocol](../../docs/phone.md#native-updates-over-https).

### Updating over a local connection

From the repo root run `pnpm phone` with one authorized phone connected and Josh OS already installed. It runs the
Android tests, signs the release for the desktop app’s server and updates in place.
It supports macOS and WSL with Windows platform-tools on PATH. Set `ANDROID_SERIAL`
to choose between devices. Keep the same signing certificate on both machines.
Android refuses an update if the signer changes. Never uninstall to work around this.

For optional local debugging, put the devices on the same trusted Wi-Fi and enable
**Developer options → Wireless debugging**. On each computer once, select **Pair device
with pairing code** on Android and run `pnpm phone --pair IP:PORT` using that dialog’s
address. Enter the code in the terminal prompt. Then run `pnpm phone`. If discovery
fails, use `pnpm phone --connect IP:PORT` with the main Wireless debugging screen’s
address, which has a different port. Wireless debugging can be off between updates.
Contacts, messaging, and normal web app updates work over the internet without ADB.

### The test version

It is called **Josh OS (test)** and can sit beside the real one. It talks to
`http://localhost:4477`, which is this computer once you run:

```sh
adb reverse tcp:4477 tcp:4477

# in the repo root: a throwaway server (the secret is "dev")
pnpm install && pnpm build
PORT=4477 JOSH_OS_DB="$(mktemp -d)/t.db" JOSH_OS_WEB=apps/web/dist node apps/server/dist/index.js
```

Useful while testing:

```sh
adb logcat -s josh-os                                          # what the app is doing (never what a notification said)
adb shell cmd notification post -t "Title" some-tag "Hello"    # a test notification
adb emu sms send 5551234567 "Hello"                            # a test text (emulator only)
```

The launcher, themed launcher, and notification resources come from the same J mark as the web and desktop icons. After changing `apps/web/public/icon.svg`, run `pnpm icons` at the repository root and commit the generated resources.

### The real version

The server's address is fixed when the app is built. A release build refuses to build
without it:

```sh
./gradlew installRelease -Pjoshos.url=https://your-josh-os.example
```

The real version only talks https.

Signing: if you do nothing, the release build is signed with this computer's debug key.
That is fine for installing over USB, but an update built on another computer will not
install over it. To use a key of your own, put these in `~/.gradle/gradle.properties`
(never in the repo):

```
joshos.keystore=/path/to/your.jks
joshos.keystore.password=…
joshos.key.alias=…
joshos.key.password=…
```

For a first install use an authorized local ADB connection. Android can restrict
sensitive permissions for sideloaded apps. The update page is for an existing install.
The Pixel update tools reject a different certificate, including a fresh debug key.

## What each file does

All in `app/src/main/kotlin/os/josh/phone/`.

**The screen**

| File | What it does |
| --- | --- |
| `MainActivity.kt` | The only screen. Holds the WebView edge to edge, shrinks it when the keyboard opens, makes Back go back in the page, and shows the first-run permission buttons. |
| `Shell.kt` | Sets up the WebView: stays signed in, opens other sites in the browser, picks files and takes photos for uploads, shows a small "can't reach josh-os" page when offline. |
| `WebMedia.kt`, `MediaDownloads.kt` | Check origins and media requests, then save chat attachments to a chosen document. |
| `Permissions.kt` | The four things Android needs a yes for, and how to ask for each. |
| `AlertTap.kt` | Where a tap on the urgent alert lands: opens the chat it was about, or the item in josh-os. |

**Seeing things**

| File | What it does |
| --- | --- |
| `Watcher.kt` | The notification listener. Android tells it about every notification; it passes on the allowed ones, and says "gone" when one leaves. Android keeps it running, so the connection lives here too. |
| `NotificationReader.kt` | Reads one notification into the fields the server wants (who, what, which conversation, can it be replied to). |
| `Texts.kt` | Reads text messages from Android's SMS store: new ones as they arrive, and the last 30 days once after pairing. |
| `Privacy.kt` | The filter. Decides what must never leave the phone. No Android code in it, so it is tested on its own. |
| `PhoneEvent.kt` | The shape of one thing reported to the server. |

**Talking to josh-os**

| File | What it does |
| --- | --- |
| `Bridge.kt` | The connection. One thread sends what is queued; another keeps a request open asking "anything for me?". Sleeps when there is nothing to do, backs off when the server cannot be reached. |
| `Api.kt` | The four web calls and what each answer means. |
| `Pairing.kt` | Gets the phone its own token from the signed-in page, by itself, and again if the server ever forgets it. |
| `Vault.kt` | Locks the token with a key held in the phone's secure hardware. |
| `Store.kt` | A small database of everything that must survive the app being killed: events waiting to be sent, commands already done, bookmarks. |
| `Backoff.kt` | How long to wait before trying again: 1 s, doubling, up to a minute. |

**Doing things**

| File | What it does |
| --- | --- |
| `Commands.kt` | Carries out reply, dismiss, alert and send-text. Remembers what it has done so nothing is ever done twice. |
| `Alerts.kt` | The one noisy notification. |
| `TextSender.kt` | Sends a text (long ones in parts) and reports whether every part went. Also the two small receivers Android calls when a text arrives or was sent. |

**The rest**

| File | What it does |
| --- | --- |
| `App.kt`, `Parts.kt` | Start-up, and the one place the pieces above are created. |
| `app/build.gradle.kts` | Build settings: the server address for each version, signing. |
| `app/src/main/AndroidManifest.xml` | What the app asks Android for, with the reason beside each line. |
| `app/src/test/…` | Tests for the filter, event shape, retry timing, WebView permissions and downloads. |

## Known limits

- **RCS chats without a bridge** sync when Google Messages stores a shared MMS copy and Android allows
  this app to read it. See `docs/phone.md` for the separate restricted-message setting.
  Private-only chats may have notification previews. Josh OS sends via SMS and MMS.
- **Conversation history** includes 30 days of recent one-to-one MMS for saved contacts
  and older SMS/MMS pages when requested. Pictures, GIFs, video and audio are fetched
  on demand from the online phone, up to 32 MiB each. Group threads are excluded.
- **Saving attachments** opens a document picker for linked chat media. Signed-in Studio
  poster and brand downloads go straight to Downloads. The WebView cannot yet save note
  attachments that use browser blob URLs.
- On phones with an **old WebView** (before the page is told about the navigation bar),
  the page stops just above the bar instead of drawing under it.
