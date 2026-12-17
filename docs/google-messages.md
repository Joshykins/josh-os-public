# Google Messages in Josh OS

## Hosted Texts on every device

Keep Google Messages as the default SMS app on the Pixel and confirm RCS
is connected. No root, privileged APK or always-on desktop is required.
The phone and private server must be online. The connector is unofficial.
See the [feasibility report](rcs-feasibility.md) for evidence and limits.

1. Deploy the matching Josh OS container with a private persistent volume.
   Follow the [private bridge guide](../apps/messages-bridge/README.md) to
   register the owner and connect Google Messages once, if needed. Use the
   hosted login already set up for the Pixel when available. Google sign-in
   and emoji verification happen outside Josh OS. Never paste session data
   into Josh OS, chat or environment variables.
2. Open **Inbox → Texts → Enable hosted Google Messages** in a signed-in
   view. Review the privacy notice and select **Enable all chats in Josh OS**.
   This applies to all signed-in devices. An offline notice means the bridge
   cannot currently supply a connected login. Check the private service and
   the phone's Device pairing screen.
3. Choose **New conversation**. Enter a number with country code or select a
   synced contact. Use **Add recipient** for groups. Creating a group can notify
   participants. Check the recipients and current service before sending.
4. Use **+** to attach one file up to 25 MiB, optionally with a caption.
   You can paste or drop files, choose photos, videos, animated GIFs or
   documents, or record and review an audio clip. Google and carrier limits
   can be lower. Incoming files up to 100 MiB can be downloaded. Use the
   updated [Android app](../apps/android/README.md#linked-google-messages-chats)
   version 0.2.11 for microphone permission and the Android Save dialog.
5. **Texts** lists hosted chats and Pixel conversations together. Number links
   from **Whole conversation** and bookmarks check the latest 100 Google
   Messages chats for a single direct match by full number. Groups stay
   separate. During a connection outage, the lookup retries automatically.
   **Open Pixel conversation** and **Message settings → Pixel conversations**
   let you choose the phone's own route, which may use SMS or MMS.
   **Disable hosted Google Messages** clears hosted access for all Josh OS
   views. Other open views clear on their next status refresh. It leaves the
   bridge login and Pixel sync intact. To revoke Google access, remove the
   paired client from Google Messages and sign out of the bridge.

**Privacy.** The server receives unfiltered messages from Google before
any login-code detection. Treat the host, its backups and every signed-in
device as able to read and send private messages. Login-code filtering is
best effort. Hosted chat data is served on demand, outside Josh OS inbox
storage, search indexing and AI hooks. Existing independent Pixel imports
still follow the rules below.

**Sending.** Check the service in the header. Send or desktop Enter submits
the message immediately. Shift+Enter inserts a line break. On touch screens,
use Send. A draft that switches from RCS to SMS/MMS asks for confirmation.
The bridge rechecks the route and SIM before sending. Josh OS never retries
a failed RCS send over SMS. Review Google Messages' own automatic resend setting.

A new bubble appears immediately. Google Messages can accept a request before
the phone confirms **Sent**. Check the phone before resending an uncertain
message. Failed drafts stay in the open view and can be lost on navigation
or reload. Tap or click a bubble to expand its timestamp and service inline.
Tap again to close it. With the keyboard, use Enter or Space.

**Link cards.** Hosted conversations use the title and description supplied
by Google Messages. When a thumbnail is available from a supported image
host, the bridge requests it over HTTPS without cookies or redirects.
The image host can see the request from the server. The app never fetches
the linked page just to generate a preview. Open the image or domain to
visit the original link. Without metadata the card shows a compact link.

**Live verification.** Compare the same chat on two signed-in views with
Google Messages. Check an incoming message, a phone-originated send and an
older page. With a consenting recipient, try a new number, a captioned
photo, a GIF, a document and a voice clip. Compare the actual transport in
Google Messages details, confirm each message appears once, and verify that
cancelling a changed route sends nothing. Test group creation only with
participants who expect the invitation. Live verification remains pending.

## Optional Pixel contact sync

Android 0.2.10 adds a hosted connection. Start with the
[private bridge guide](../apps/messages-bridge/README.md). Google login and
emoji verification belong to the upstream connector. The host has access to
the Google session and unfiltered messages. Use only a trusted private host.
The Android app never asks for your Google password or browser session.
Leave the private login JSON field in version 0.2.9 empty.

Once the upstream account is connected, issue a one-time Josh OS code on
the bridge. Long-press the Josh OS icon on the Pixel, open **Google Messages**
and enter the bridge HTTPS address and that code. **Connect and sync** enables
automatic discovery for saved direct RCS chats. The phone skips ambiguous
numbers and chats explicitly switched back to SMS. A Google account has
yet to be tested with this build.

## Sending from Pixel conversations

In **Pixel conversations** or an expanded Inbox text, **Send** queues the
message on the displayed route. A picture on a carrier route uses MMS.
If a draft loses its RCS connection, confirm the change or choose **Cancel**
to keep the draft. An RCS failure never triggers an automatic carrier send.

Beeper can report matched reactions and receipts. Its
[send API](https://developers.beeper.com/desktop-api-reference/typescript/resources/messages/)
offers no RCS-only setting. Its [Google Messages guide](https://help.beeper.com/chat-networks/google-messages-getting-started-guide)
describes SMS fallback. Josh OS does not use this API for sending texts.

## Pair a computer

1. On the Pixel, open **Google Messages → profile picture → Device pairing**.
   Choose your account if prompted.
2. On the computer, open [Messages for web](https://messages.google.com/web/)
   and sign in with the same account.
3. On the phone, choose the emoji shown on your computer.
   You can revoke the connection in **Device pairing**.
   See [Google’s instructions](https://support.google.com/messages/answer/7611075).

Google pairs the browser with the phone. Josh OS receives no authorization
to read private Google Messages history or send through that pairing.
The optional [Chrome companion](phone.md#reactions-and-receipts-from-paired-chrome)
can match reactions and receipts against messages already in Josh OS.

## Existing experimental direct links

The 0.2.10 development build removes the private login field. Google’s [published OAuth scopes](https://developers.google.com/identity/protocols/oauth2/scopes)
do not include access to a personal Google Messages inbox. The unofficial
[mautrix-gmessages](https://github.com/mautrix/gmessages) library requires a Google
session for its account flow. Browser pairing cannot create that session in Josh OS.

Existing on-device links continue to use the optional Go client. Both modes
share conversation checks and RCS message handling. Only the on-device mode
requires linking the Go library into the Android app.

## Build with support for existing links

1. Deploy the matching server and web changes before enabling a conversation.
   The ordinary Android build supports the hosted bridge and SMS/MMS. The optional build requires
   a Linux or macOS host with JDK 17, Android SDK 36, Go 1.27.5, and NDK
   27.1.12297006 under `ANDROID_HOME/ndk` or a compatible `ANDROID_NDK_HOME`.
   It targets ARM64 Android 13 and newer.
2. For a build without installation, run from the repository root with the
   usual Android signing configuration and SDK environment.

   ```sh
   (cd apps/android/messages && go vet ./... && go test -race ./...)
   (cd apps/android && ./gradlew -Pjoshos.messages=true testDebugUnitTest assembleRelease \
     "-Pjoshos.url=${JOSH_OS_URL:?Set JOSH_OS_URL first}")
   ```

   For the existing local install workflow use `JOSH_OS_MESSAGES=true pnpm phone`.
   Keep that switch for subsequent builds intended to maintain the link. Switching
   builds with the same Android version code will fail the installer's version check.
   See the [Android release guide](../apps/android/README.md) before publishing.
   The linked library is AGPL-3.0 licensed. Review its license and source distribution
   requirements before sharing a linked APK.

3. Open Josh OS once, then long-press the launcher icon and choose
   **Google Messages** to manage existing selections or forget the link.
   **Automatically add saved RCS chats** opts into importing recent history for
   matching one-to-one conversations. The phone checks up to 400 recent chats
   every five minutes while running. It skips ambiguous numbers and chats you
   explicitly switched to SMS. Stopping discovery preserves existing selections.

## What goes where

The account grants the paired client access to Google Messages on the phone.
The native setup screen has no web interface. Android Keystore protects media
references and the phone’s bridge credential, or an existing on-device session.
In hosted mode the private bridge stores the Google login. The existing SMS,
notification and address book permissions still apply independently.

For a selected number, the phone imports the newest 100 records, filters login codes
before queuing messages, and sends the usual inbox fields with a transport and a
`gm:<conversation>:<message>` key. Previous messages enter as read history. New
incoming messages enter the inbox and phone-originated sends appear in the thread.
The phone checks for changes every four seconds while active and refreshes recent
history on reconnect and roughly every five minutes while running. After a long
outage use **Load earlier from phone** to retrieve messages outside that window. The server
accepts a cursor for pages whose live messages travel separately through the outbox.
Supported attachments are retrieved on demand up to 32 MiB. Synced messages are
visible to Josh OS like other inbox content.

The phone skips shared SMS/MMS copies for selected numbers. Migration reconciles
a unique matching record by device, number, direction, body and time within one
second. Ambiguous matches can still appear twice. Notifications that lack a direct
phone number can still appear in the general inbox. Google Messages notification
replies ask for approval because the app chooses the transport and may use SMS.

## Send and recovery checks

- The address book carries an opaque selection ID for each enabled number.
  Approval includes that ID and the phone ID. The server queues a separate
  `sendRcs` command. The phone rechecks the current selection, saved number,
  direct conversation and RCS-enabled SIM, and requests forced RCS. Josh OS
  never retries an RCS command as SMS. Review Google Messages' own automatic
  resend setting if SMS fallback is unacceptable.
- **Sent** requires a completed outgoing RCS message with the matching transaction
  and conversation. This does not establish delivery to the recipient. If the
  request times out, check Google Messages before composing another message.
  A late success can appear as a separate outgoing message.
- **Delivered** and **Read** use Google’s outgoing message status. The direct
  link matches the sending device, number, conversation and message ID. A late
  delivery event cannot replace a read receipt. The typing indicator uses
  a temporary selection ID and expires automatically. Drafts stay local.
- For a live test, compare recent history in both apps, including one message
  sent on the phone. Check an incoming message appears once. With a consenting
  recipient, approve one test from Josh OS and verify the transport in Google
  Messages' message details. Check the same transaction appears only once after
  reconnecting. Verify an unselected number still shows SMS/MMS.
- To revert a number, choose **Switch … back to SMS/MMS** on the setup screen.
  **Forget link on this phone** clears the local session and selections. Also
  remove the paired client in Google Messages under **Device pairing**.
  Synced history remains in Josh OS. Direct attachments require an active link.
  If the hosted bridge is unreachable, revoke the phone on the host too.
  Legacy on-device links still require the optional Go client. Selected numbers stay protected against a silent change to SMS.
