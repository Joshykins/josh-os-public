# The phone

How the Android app and the Kaizen server talk. This is the whole contract: build the app
against this page and nothing else.

The idea: the phone tells the server what it sees (notifications, texts). An AI looks at each
thing and says how much it matters. The server tells the phone what to do: buzz for the rare
urgent thing, send a reply the user approved, clear a notification that was handled elsewhere.

```
phone ──  POST /api/phone/events  ──▶ server ──▶ inbox ──▶ AI triages (see ai.md)
phone ◀── GET  /api/phone/commands ── server ◀── you approve a reply / AI says "urgent"
phone ──  POST /api/phone/commands/ack ─▶ server
```

Everything is JSON over HTTPS. Times are milliseconds since 1970 (`System.currentTimeMillis()`).

## The privacy rule (read this first)

Some things must never leave the phone. The app drops them **on the phone, before anything is
queued or sent** — the server has no filter of its own and must never see them:

- **Anything from a banking, password-manager or authenticator app.** Keep a built-in list of
  package names (banks, PayPal/Venmo/Cash App-style wallets, 1Password, Bitwarden, LastPass,
  Dashlane, KeePass apps, Google Authenticator, Microsoft Authenticator, Authy, Duo, Okta
  Verify, …) and also drop any package whose name contains `bank`, `authenticator`, `otp`,
  `2fa`, `password` or `wallet`.
- **Anything that looks like a login code**, in a notification or a text (old texts sent as
  history included). Drop it when the title or text has a 4–8 digit number (also `123 456` or
  `123-456`) near any of: code, OTP, passcode, password, PIN, verify, verification, one-time,
  2FA, login, log in, sign in, security, authenticate. Also drop the machine formats: text
  starting with `<#>`, or containing `@domain #123456`.
- **Anything Android marks sensitive or secret**: `notification.visibility ==
  Notification.VISIBILITY_SECRET`, and anything the system has redacted for notification
  listeners (Android 15 and later hide one-time codes from ordinary listeners — leave them
  hidden, do not request `RECEIVE_SENSITIVE_NOTIFICATIONS`).

When unsure, drop. Dropped things are not reported at all — no "something was hidden" event.

Also never send (not private, just noise that would loop or clutter):

- the app's own notifications (the alert it shows is not news),
- group summaries (`FLAG_GROUP_SUMMARY`), ongoing ones (`isOngoing()`), foreground-service and
  media-playback notifications,
- notifications from the default SMS app once the app has SMS access (those arrive as texts;
  see "Texts" for the one gap).

## Pairing

The app holds a token of its own. It never keeps the owner's secret.

1. Make a device id once and keep it: 4–64 characters of `A-Z a-z 0-9 _ -` (a random UUID is
   fine).
2. Ask the user for the server address and the Kaizen secret, once.
3. Sign in — this gives a session cookie:

   ```
   POST /api/login
   {"token":"<the secret>"}

   204  Set-Cookie: josh_os=…
   401  {"error":"That secret didn't match."}
   429  {"error":"Too many attempts. Wait a minute."}      (8 tries a minute)
   ```

4. Pair, sending that cookie:

   ```
   POST /api/phone/pair
   Cookie: josh_os=…
   {"deviceId":"pixel-3f9c2a51","name":"Pixel"}

   200  {"deviceId":"pixel-3f9c2a51","token":"0mx9s6zx…"}       a long random string
   401  {"error":"Signed out."}                  no session, or sent from another site
   400  {"error":"deviceId: …"}                  bad device id, or the body is not JSON
   405                                           not a POST
   ```

5. Keep `token` in the Android Keystore (EncryptedSharedPreferences). Forget the secret and the
   cookie.

`name` is what the app shows as where an item came from. Pairing the same device id again gives
the same token (and updates the name), so it is safe to repeat. A browser page that is already
signed in can make the same call and hand the token to the app.

Every other call carries `Authorization: Bearer <token>`. The token opens only `/api/phone/*`:
not the notes, not the sync socket, not the AI tools.

## Errors, the same for every call below

| Status | Meaning | What the app does |
| --- | --- | --- |
| 200 | Taken. | Carry on. |
| 400 | The body is not JSON, `deviceId` is missing, or the shape is wrong. `{"error":"…"}` says where. | A bug in the app. Do not retry the same body. |
| 401 | `{"error":"This phone is not paired."}` — no token, or one the server does not know. | Stop, and ask the user to pair again. |
| 403 | `{"error":"That token belongs to another device."}` — `deviceId` does not match the token. | A bug in the app. |
| 405 | Wrong method. | A bug in the app. |
| 413 | Body over 2 MB. | Split the batch and send again. |
| 5xx, no answer | The server is down or the network is. | Retry the same body: wait 1 s, then double, up to 60 s. |

## Reporting what the phone sees

```
POST /api/phone/events
Authorization: Bearer <token>

{
  "deviceId": "pixel-3f9c2a51",
  "events": [
    {
      "kind": "notification",
      "key": "0|com.whatsapp|1|sam|10123",
      "app": "com.whatsapp",
      "appName": "WhatsApp",
      "sender": "Sam",
      "thread": "sam-shortcut-id",
      "title": "Sam",
      "text": "Are we still on for lunch?",
      "at": 1796436978000,
      "canReply": true
    },
    {
      "kind": "text",
      "key": "sms:881",
      "sender": "Ana",
      "thread": "+15550001",
      "text": "Dinner on Friday?",
      "at": 1796436979000
    }
  ]
}

200  {"accepted":2,"rejected":[]}
200  {"accepted":1,"rejected":[{"index":1,"reason":"key: Invalid input: expected string, received undefined"}]}
```

- At most **500 events** and **2 MB** a call. Send more in further calls, oldest first.
- A 200 means everything is dealt with: drop the whole batch from the phone's queue, the
  rejected ones too (they are malformed and will never be accepted).
- **Sending a batch twice is safe.** After a dropped connection, send it again unchanged.
- Keep a queue on disk so nothing is lost while offline.

### Fields

| Field | Needed | What it is |
| --- | --- | --- |
| `kind` | yes | `"notification"` or `"text"`. |
| `key` | yes | The phone's own name for the thing (below). 1–512 characters. |
| `at` | yes | When it happened, in milliseconds. |
| `app` | notification | The package name. Leave out for texts (the server files them under `sms`). |
| `appName` | no | The app's label, as the user knows it. |
| `sender` | no | Who it is from, as a name. |
| `thread` | texts: yes | Which conversation it belongs to. Items with the same `app` and `thread` read as one conversation. |
| `title` | no | Up to 500 characters. |
| `text` | no | Up to 8000 characters. |
| `canReply` | no (false) | The notification offers an inline reply. |
| `direction` | no (`"in"`) | `"out"` for a text the user sent. |
| `removed` | no (false) | The notification left the shade. |
| `history` | no (false) | An old text, uploaded so conversations read back. |

Missing optional fields may be left out or sent as `null`. Longer strings are cut, not refused.

### Notifications

From a `NotificationListenerService`. In `onNotificationPosted(sbn)`, after the privacy rule:

| Field | Android source |
| --- | --- |
| `key` | `sbn.getKey()` |
| `app` | `sbn.getPackageName()` |
| `appName` | `packageManager.getApplicationLabel(...)` for that package |
| `title` | `extras.getCharSequence(Notification.EXTRA_TITLE)`; for a conversation, `EXTRA_CONVERSATION_TITLE` when set |
| `text` | `EXTRA_BIG_TEXT` when set, else `EXTRA_TEXT`. For a messaging-style notification (`NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification`): the unread messages, oldest first, one per line; in a group chat each line is `Name: words` |
| `sender` | Messaging-style: the newest message's `getPerson().getName()`. Otherwise leave out |
| `thread` | Conversations only: `notification.getShortcutId()` when set, else the conversation title. Otherwise leave out |
| `at` | Messaging-style: the newest message's `getTimestamp()`. Otherwise `sbn.getPostTime()` |
| `canReply` | True when any action (`notification.actions`, and the wearable extender's) has a `RemoteInput` with `getAllowFreeFormInput()` |

Rules:

- Apps post again under the same `key` when a conversation gets a new message. Just send the
  event again with the new words: while the item is open the server updates it (and has the AI
  look again); once it is done, the server starts a new item.
- **If the newest message in a messaging-style notification is the user's own** (its person is
  null or is `getUser()`), send nothing. That is the app showing a reply back, not news.
- In `onNotificationRemoved(sbn, rankingMap, reason)` send
  `{"kind":"notification","key":sbn.getKey(),"at":now,"removed":true}`. The server marks the
  item done. Send it for every reason; it is harmless when the server itself asked for the
  dismissal.
- When the listener connects (`onListenerConnected`), send what `getActiveNotifications()`
  holds. Sending things the server already has is safe.

### Texts

SMS is read from the system's own store, `Telephony.Sms` (`content://sms`), with `READ_SMS`.
The app does not need to be the default SMS app. Watch the store with a `ContentObserver` (or
the `SMS_RECEIVED` broadcast with `RECEIVE_SMS`) and send each new row, after the privacy rule:

| Field | Android source |
| --- | --- |
| `key` | `"sms:" + _ID` — names that one message for good; the server never stores a key twice |
| `thread` | The other person's number: the `ADDRESS` column, in E.164 when it can be (`PhoneNumberUtils.formatNumberToE164`). Use the same form every time |
| `sender` | The contact's name (`ContactsContract.PhoneLookup`), when there is one |
| `text` | `BODY` |
| `at` | `DATE` |
| `direction` | `TYPE == MESSAGE_TYPE_INBOX` → `"in"`; `MESSAGE_TYPE_SENT` → `"out"`. Skip drafts, outbox and failed rows |

Rules:

- A text the user sends from the phone itself is sent as `"direction":"out"`. The server takes
  it as the answer to what came before in that conversation and marks those done.
- **Do not report a text the app itself sent for a `sendText` command** — the server already
  has it. If the app cannot tell, make sure the command's ack reaches the server first; the
  server can associate a single matching legacy SMS within 30 seconds. Rows with a
  different Android creator carry `external: true`. Shared MMS rows never use this fallback.
- After pairing, upload recent conversations (say the last 30 days) with `"history":true`, so
  replies can be read in context. History is never shown as something to deal with.
- Android watches the MMS and combined conversation providers for direct messages with
  saved numbers. It checks the last 30 days after pairing and on changes, then checks again
  on reconnect and about every five minutes during normal command polling. Local row IDs
  keep previously queued messages out of later batches. The queue survives loss of network.
- Google Messages can save RCS copies in the shared MMS store. On this Pixel, reading
  restricted copies requires separate user approval of Android’s per-app
  `READ_RESTRICTED_MESSAGES` setting. This is broader than a single conversation.
  Kaizen never grants itself access. The user can revoke the setting for `os.josh.phone`
  from their authorized computer with `adb shell cmd appops set os.josh.phone READ_RESTRICTED_MESSAGES default`.
  Messages that Google Messages keeps private remain unavailable. Notification previews can
  still supply partial context. Outgoing texts and pictures use the phone’s SMS and MMS service.

## Direct Google Messages

The [Google Messages guide](google-messages.md) explains why browser pairing
cannot authorize Kaizen to send RCS. The standard Android client
can link to an [independent bridge](../apps/messages-bridge/README.md).
The optional Go client can maintain direct links established in 0.2.9.
Both connections use this protocol.
A selected contact publishes a UUID in `rcs`. The authenticated address book associates
that selection with its device. Approvals carry `replyRcs`, and only the matching phone
can settle the resulting `sendRcs` command. History and media use `gm:<chat>:<message>`
keys. A successful acknowledgment can include a matching `googleKey`. Later
`rcsUpdate` events advance outgoing RCS status and reaction badges by device, thread and key. They
never create a bubble. The phone posts only the active selection IDs to
`/api/phone/typing`. The server checks its address book, keeps the result in
memory for eight seconds and exposes it only to a signed-in conversation.
For other numbers, **Send** queues SMS or MMS directly. If an RCS draft
switches to a carrier route, the composer asks for confirmation first.

## Reactions and transport

An exact Google message ID on a linked RCS route takes priority over companion
metadata. A signed-in browser posts an explicit choice to `/api/phone/rcs/react`.
Only the selected phone can take the action, once, through a poll with
`reactions=1`. The phone verifies the current selection. The bridge rechecks
the direct participant, SIM, message, existing reaction and expiry. The phone
returns the result at `/api/phone/rcs/result`. Acceptance never creates a
badge without a matching update from Google. Other conversations retain the
optional companion behavior described below.

The Pixel's shared store can contain a single emoji with its own message identifier and
no identifier for the message that received the reaction. This occurs in both directions.
Never infer a target from position, timing, a media label or the fact that a row is restricted.
The conversation view recognizes supported English reaction and removal texts with a full,
unique quotation on the same phone and thread. It folds them in message order before paging.
Bare emoji stay as messages unless the phone, Beeper or paired browser can reconcile them
with real reaction badges. Existing owner-chosen links still work and can be undone.

The standard build uses Android SMS and MMS sends. Android 17 can ask the default app to upgrade a send,
but there is no reaction operation or confirmed RCS transport in this interface. **Sent**
indicates phone success only. The Google Messages for web link opens the official client
without passing a contact, message or account token. Pairing there is separate.

## Reading a saved contact’s conversation

Opening a contact, pressing Refresh or loading older messages sends a signed-in
`POST /api/phone/history` with the number and an optional exclusive `before` timestamp.
Starting with phone 0.2.4, a page with more results returns `beforeKey` as well as `oldest`.
Pass those back as `beforeKey` and `before` to continue through ties. At the same time
MMS comes before SMS, with higher IDs first in each store. Only eligible rows can form
the boundary. A final page returns a null `oldest`.
The phone advertises `history=1` on its command poll and receives a separate `history`
request with an ID, number and timestamp. It resolves a single recipient in Android’s
shared SMS/MMS threads and returns up to 120 records, newest first, to
`POST /api/phone/history/result`. Results must belong to that request, phone and number.
The server stores the events as read history and deduplicates by device and SMS/MMS row ID.
The request expires after 25 seconds. Only message text and media labels are imported.
The same on-device login code filter applies. Groups and private RCS storage are excluded.

## Viewing message media

History contains text and labels. Phone 0.2.4 also sends `mediaOffsets` for MMS, so typed
labels remain plain text. Recent envelopes are checked again while parts arrive.
For a nearby attachment the signed-in viewer posts
an inbox ID and UTF-16 label offset to `/api/phone/media`. The server checks the device,
saved number and MMS record, then sends one request on a `media=1` poll. Android rechecks
permissions, contact, direct thread, date, subject, login code filter and media part.
It sends the original bytes to `/api/phone/media/<request UUID>` with its own token.
The server streams the response only to that waiting viewer. The request expires after
60 seconds or when the viewer leaves. There is no saved server copy or public media link.
The viewer releases its blob URL on unmount. The phone must be online, the browser must
support the format, and each attachment is limited to 32 MiB.

## Contacts and outgoing pictures

With contacts permission the paired Android app posts a snapshot to `/api/phone/contacts`
on startup and after address book changes. The JSON contains `deviceId`, `allowed` and
`contacts`, an array of name and number pairs. A successful response returns `count`.
Permission loss replaces the snapshot with an empty one when the app reconnects.
A signed-in session can GET the combined directory. These records stay outside the
inbox, AI tools and document sync.

A signed-in client can POST a JPEG of up to 280,000 bytes to `/api/phone/pictures` and
GET it by appending its returned ID. The image is stored privately in SQLite. Sending
sets `replyImage` on the queued text. The caption in `reply` may be empty. The phone
receives a distinct `sendPicture` command with `to`, `text`, `image` (ID) and `jpeg`
(base64). It acknowledges Android’s MMS send result using the same rules as SMS.
A missing picture fails the entire command.

## Asking what to do

```
GET /api/phone/commands?deviceId=pixel-3f9c2a51&wait=25
Authorization: Bearer <token>

200  {"commands":[]}                              nothing came up within the wait
200  {"commands":[
       {"id":"0mx9s70ri2i5d6b4d1a1r","type":"alert","inboxId":"0mx9s6zx…","phoneKey":"0|com.whatsapp|1|sam|10123",
        "thread":"sam-shortcut-id","to":null,"title":"WhatsApp · Sam","text":"Sam: your car is being towed"}
     ]}
```

The server holds the request open until there is something to do or `wait` seconds pass (0–50;
25 when left out). As soon as it answers, ask again. Set the HTTP client's read timeout above
`wait` (`wait + 15 s`). One request at a time per device.

Every command has the same fields; the ones that do not apply are `null`. `phoneKey` is the
`key` the phone gave when it reported the thing: a notification's key, or `sms:…` for a text.

| `type` | When | Fields that matter | What the app does |
| --- | --- | --- | --- |
| `alert` | An AI judged something urgent. **The only thing that may make noise.** | `title`, `text`; `phoneKey` and `thread` say what it is about (may be `null` for something an AI raised itself) | Show its own high-importance notification with sound and vibration. Tapping it opens the original notification's `contentIntent` if `phoneKey` is still showing, else Kaizen. |
| `reply` | The user approved a reply to a notification. | `phoneKey`, `text` | Find the showing notification with that key (`getActiveNotifications()`), take its action with a free-form `RemoteInput`, fill it (`RemoteInput.addResultsToIntent`) and fire `action.actionIntent.send(...)`. |
| `sendText` | The user approved a text. | `to` (the number), `text` | `SmsManager.divideMessage` + `sendMultipartTextMessage`, with sent-`PendingIntent`s to learn the outcome. |
| `dismiss` | The item was handled somewhere else. | `phoneKey` | `cancelNotification(phoneKey)`. |

Then say how it went:

```
POST /api/phone/commands/ack
Authorization: Bearer <token>

{"deviceId":"pixel-3f9c2a51","results":[
  {"id":"0mx9s70ri2i5d6b4d1a1r","ok":true},
  {"id":"0mx9s70uy2q4h3i695z5r","ok":false,"error":"The notification is gone."}
]}

200  {"ok":true,"unknown":[]}
```

| Command | `ok: true` means | `ok: false` |
| --- | --- | --- |
| `alert` | It was shown. | Counts as told anyway; the server does not ask twice. |
| `reply` | The reply intent was fired. The server marks the reply sent and the item done. | The user sees "failed" with your `error` (up to 500 characters) and can try again. Use it when the notification is gone or has no reply action. |
| `sendText` | Every part came back `RESULT_OK`. | As above. |
| `dismiss` | The notification is gone — also true if it was already gone. | Nothing happens. |

`unknown` lists ids the server no longer has (the user took the reply back, for instance).
Ignore them.

A result may carry `completedAt` in phone milliseconds. On successful sends this supplies
`sentAt` separately from inbox dismissal and server receipt. The first device to take a
command retains it across redelivery. Only that device may acknowledge the command.

### Retry rules for commands

- A command that is not acked within **60 seconds** is handed over again, **with the same
  `id`**. Once acked it is never handed over again.
- So the app must remember the ids it has carried out (on disk, for a day) and **never carry
  one out twice**. If a known id arrives again, do not act — just ack it again with the same
  result.
- Ack as soon as the outcome is known, and retry the ack until it gets a 200. Acking the same
  id twice is safe.
- A reply that the user rewords gets a new `id`. An answer about the old wording changes
  nothing.

## Staying connected

- Run the long-poll loop from the notification listener (the system keeps it alive) or a
  foreground service.
- Ask the user to exempt the app from battery optimisation
  (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`). Without it, Doze cuts the network and an
  urgent alert waits until the phone next wakes.
- On a network error: wait 1 s, then double, up to 60 s. Reset after any answer.
- Send queued events whenever the network comes back, before asking for commands.

## What the user needs to grant

- Notification access (the listener).
- SMS: `READ_SMS`, `RECEIVE_SMS`, `SEND_SMS`. Without them the app still works for
  notifications; texts and `sendText` do not.
- `POST_NOTIFICATIONS`, for the alert.
- Contacts (`READ_CONTACTS`) is optional; it fills in names and syncs the phone directory.

No root, no accessibility service, no Tasker.

## What the server does with it (for orientation)

- Each event becomes an item in the `inbox` collection, which syncs to every signed-in device.
- An AI gives each item a level — `urgent`, `normal` or `low` — a one-line summary, and
  sometimes a draft reply. It can never send anything: a reply goes out only after the user
  approves it on a signed-in device.
- Finished notifications are forgotten after 30 days. Texts are kept.

## Where the app differs from this page

The Android app (`apps/android`, see its README) was built after this page was written. Where
the two disagree, the app is right:

- **Pairing.** The app does not ask for an address or a secret. The address is fixed when the
  app is built, and the app gets its token by itself from the signed-in page. If the server
  forgets the phone, it pairs again by itself.
- **Where the token is kept.** An Android Keystore key, not EncryptedSharedPreferences (which
  is deprecated).
- **`removed` events.** Sent only for notifications the app reported. Nothing is ever sent
  about a notification that was dropped for privacy, not even that it went away.
- **Hidden content.** Android 15 and later replace sensitive text with a stock sentence. The
  app drops those notifications instead of passing the sentence on.
- **App names.** Reading `appName` needs the `QUERY_ALL_PACKAGES` permission.
- **Texts and privacy.** Only login codes are held back from texts. A bank's alert text is
  passed on, because the private-app rule is about notifications, not texts.
- **History.** SMS imports once on first pairing. MMS syncs continuously for direct saved contacts.
- **First run.** Four things to allow, not two: notifications, texts, alerts, staying connected.

Not yet tried on a real phone: replying, sending a text, and the urgent alert. On an emulator
all three work.

### Reactions from the paired Pixel

Starting with Android 0.2.7 the app asks once for Beeper's optional read
permission when Beeper Android is installed. Declining leaves regular texting
available. The [Android provider](https://developers.beeper.com/android/content-providers/api-reference/)
exposes reactions on original messages. Kaizen watches the chats provider
and checks again on the existing phone connection after reconnects or missed
notifications. It checks up to 150 messages per matched direct Google Messages
chat. The phone drops private records locally, checks the saved contact and
compares salted message keys. Its paired token only accesses its own records
at `/api/phone/beeper/android`. The phone needs no desktop connection to read
badges.

The desktop supplements the phone with receipts and native reaction controls.
When both sources match, Kaizen keeps both target IDs and takes the current
badges from the phone. Older or unsupported media can lack a match.

### Sending, changing and removing reactions

Use the smiley next to a matched bubble to choose an emoji, replace yours or
remove it. Controls appear only for verified direct conversations where
Beeper Desktop reports full reaction support and a limit of one per person.
The Android provider exposes no native reaction write operation. Keep Beeper
Desktop and the Windows worker running to send reactions from Kaizen.

Only a same-origin signed-in browser can POST a choice to
`/api/phone/beeper/react`. The server sends a one-use request to a waiting
worker. It expires in 12 seconds. The worker checks the account, recipient,
capabilities, unique message, previous reaction and expiry before one native
reaction request. It checks Beeper for the result. A queued result is not a
delivery receipt. Failed or uncertain requests are never retried by Kaizen.
There is no SMS fallback, background reaction rule or durable command queue.

### Background reactions and receipts on Windows

The optional worker in `apps/beeper` runs at Windows sign-in with Node 22 and
Beeper Desktop. The phone still supplies filtered history. The worker checks
Beeper about every 30 seconds, rotating through older chats. It needs neither
Chrome nor an open Kaizen window. When Windows sleeps, updates wait until
the next check. Other signed-in Kaizen devices receive the results through
normal inbox sync. After Beeper accepts a reaction, the worker rechecks that
conversation after 1, 6 and 20 seconds to catch late phone records. These
checks only read Beeper and never repeat the reaction.

The Pixel sometimes reports a reaction as a separate MMS emoji. Kaizen
checks the uninterrupted portion of the latest matched Beeper history.
For each direction and emoji, the extra MMS count must equal the number of
matching badges. An unrelated reply does not prevent this check. A separate
message confirmed by Beeper always keeps or regains its own bubble.

There are two independent approvals. [Google Messages pairing in Beeper](https://help.beeper.com/en_US/chat-networks/google-messages-getting-started-guide)
uses Google sign-in and the Pixel emoji challenge. This is a [Beeper Cloud
connection](https://help.beeper.com/en_US/troubleshooting/beeper-on-device-vs-beeper-cloud-what-goes-to-beeper-servers).
Google credentials and chats are handled by Beeper separately from the Kaizen
phone filter. Review that tradeoff before pairing. Initial imports are limited
to the most recent 50 messages in each of up to 25 chats. Older history may
have no available reactions. The other approval grants access to the local
Beeper API. The worker uses a read/write token. Background sync uses only
loopback GETs. The explicit reaction control can POST or DELETE a reaction on
that target. The worker never sends a text, marks a chat read or downloads media.

For a new installation, copy `access.mjs`, `match.mjs`, `sync.mjs`, `reactions.mjs` and
`start.ps1` to `%LOCALAPPDATA%\JoshOS\Beeper`. Run the following there as
the Windows user who runs Beeper.

1. Run `node.exe access.mjs authorize` and approve the local connection.
2. Run `node.exe access.mjs pair` once. This creates a new random Kaizen
   credential. Windows DPAPI protects both secrets under the current user.
   Register only the digest in `pair.sha256` with an owner-authenticated
   HTTPS POST to `/api/phone/beeper/register` using JSON `{"digest":"<hex>"}`.
   Registration replaces any prior worker. Keep the owner token off the worker.
3. Run `.\start.ps1`. New installations use **Kaizen Messages sync**. Upgrades reuse the existing **Josh OS Messages sync** task.
   The local `status.json` contains a timestamp, state and counts. For updates,
   stop the task, replace the scripts and restart it without pairing again.

The worker exchanges short-lived salted contact and message fingerprints with
`/api/phone/beeper`. It considers only one connected Google Messages account
and direct chats matching the saved phone history. It sends only opaque IDs,
matched indices, receipts, reaction emoji and sync status. The server checks
the contact permission and original records again before applying a one-use
ticket. No message bodies, media, names, numbers or Beeper keys are uploaded.
A reaction must be on a uniquely matched message. Extra provider emoji require
matching counts in a continuous, reconciled interval. A gap in older history
cannot clear a newer standalone emoji. The original records remain recoverable.

To disconnect, stop and unregister the sync task, revoke the local
approval in Beeper and POST `{"digest":null}` to the owner registration route.
Removing the separate Google Messages account from Beeper affects its stored
history. Review Beeper's account settings before doing so.

### Reactions and receipts from paired Chrome

The shared Android SMS/MMS provider sometimes contains an emoji without a
target. The phone cannot identify a reaction from that row. Google Messages for
web displays native reactions on their actual bubbles. The optional Chrome
companion reads that public interface locally. It uses the existing Google
pairing and the signed-in Kaizen tab. USB is unnecessary.

1. Download `/kaizen-messages.zip` from Kaizen and unzip it to a permanent
   folder. A checkout can use
   `apps/messages-chrome` directly.
2. Open `chrome://extensions`, enable Developer mode, choose Load unpacked and
   select the folder containing the manifest. Reload both tabs.
3. For this optional source, open Google Messages for web in that profile. Pair it through
   Google if needed. Open a saved direct conversation. Chrome syncs the loaded
   messages every few seconds while Kaizen is open. Scroll up in Messages for
   older history. The other Kaizen clients get matched details through normal
   inbox sync. Remove the extension to disconnect.

Only the configured production origin can request a match. No cookies, Google
tokens, new sign-in page, or stored browser credentials are involved. The
browser compares a salted digest of a unique saved contact name, then the
minute, direction, normalized text and media of phone-filtered records.
Only matched indices, message and conversation IDs, reactions, RCS indicators
and receipt states return to the app. The reader emits no message body or
attachment. It skips duplicate keys, group indicators and unreadable badges.
The English date and reaction labels can change with Google's interface.
Messages outside the loaded page retain their last confirmed details.

The Google bubble supplies the target even when the Android copy is missing.
Extra MMS emoji can be omitted from display only on a fully reconciled page
with corresponding reaction counts. The provider records stay intact. Use
**Conversation options → Review phone-only emoji** in the header to restore an omitted
bubble. A restored bubble stays visible through later syncs. An
emoji that matches its own Google bubble remains a message. Unmatched records
still use the quoted-reaction rules. Google provides no
reaction time here.

The per-bubble action checks the live chat and target again, then focuses that
bubble in Google Messages. Choose, change or remove the reaction there. The
extension never clicks a send or reaction button. RCS composition and transport
selection remain in Google Messages. The standard Kaizen composer uses the
phone's SMS and MMS APIs.

## Native updates over HTTPS

The [operator and Pixel setup guide](../apps/android/README.md#internet-updates) covers
the initial in-place upgrade. The server keeps one signed APK in its private database.
No server process needs an Android signing key, ADB access or a connection into the phone.

- A signed-in browser can GET `/api/phone/update` for `{ latest }`. The release is null
  or `{ code, version, sha256 }`. A browser or paired phone can GET
  `/api/phone/update/<sha256>.apk` for those exact bytes. All responses are private and
  uncached. No tokens in links. Replaced binaries are unavailable.
- A paired phone POSTs its installed code, version, lowercase APK SHA-256 and boolean
  `automatic` to `/api/phone/update`. The server uses the bearer token to identify
  the device, timestamps the report, and returns the same release metadata. The app
  checks on resume and about once a minute while the existing connection is active.
  The reporting path never receives private content, actions or URLs to execute.
- The publisher signs a PUT with the release metadata in `X-Release` and the APK as its
  body. It signs a GET to read reports or check the served bytes. Ed25519 signatures
  cover four newline-separated strings, with no trailing separator after the last field.
  These are `josh-os/phone/update`, the method, the millisecond time in `X-Published-At`,
  and the metadata header for PUT, empty for status or `update/<sha256>.apk` for download.
  `X-Publisher-Signature` is base64. The server accepts two minutes of clock skew,
  verifies the signed hash and rejects conflicting or lower version codes.
- Android checks a strictly higher code, matching package, version, file hash and the
  exact current signing certificate before submitting a self-update to PackageInstaller.
  Android also enforces its own installation rules. A download or installer callback
  alone never counts as a verified update. The paired app must report the new bytes.
