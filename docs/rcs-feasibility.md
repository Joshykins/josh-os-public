# One Google Messages inbox across Josh OS

**Assessment · December 16, 2026**

A shared inbox is feasible on an unrooted Pixel. Leave Google Messages as
the default SMS app with [RCS connected](https://support.google.com/messages/answer/7189714).
Josh OS uses one paired Google Messages client on the private server. Web,
desktop and Android show the same hosted Texts view. A desktop can be off
after setup. The server and phone need connectivity for live messaging.

The code is implemented and tested locally. Live account pairing, message
delivery and compatibility with this Pixel still need a real-device trial.
See [setup and verification](google-messages.md#hosted-texts-on-every-device).

## What each layer can do

| Goal | Implementation and limits |
|---|---|
| Start a new number or group | The server calls the phone through the linked client. Enter numbers or choose synced contacts. Opening a new group can notify members. |
| Read from multiple devices | All signed-in views share one login and request recent conversations and paged history. Search covers loaded names, numbers and previews. Historical availability depends on the phone. |
| Send media | One attachment per send, optionally with a caption. Photos, animated GIF files, video, audio, recorded voice and documents use the linked upload path. A voice clip is an audio attachment. No GIF search service is required. |
| See the transport | The header shows the current route. Individual messages show SMS, MMS or RCS when reported. An accepted request alone proves neither transport nor delivery. |
| Avoid unapproved SMS | RCS sends request forced RCS and check SIM readiness. A route change stops the send. Carrier sends require explicit confirmation. Check Google's automatic resend setting separately. |
| Protect privacy | The hosted client sees unfiltered content and sensitive Google session data. Access extends to every signed-in Josh OS view after opt-in. The linked feed stays separate from the regular inbox and AI. The Pixel's selected-contact sync is independent. |

## Why this route

[Google's pairing guide](https://support.google.com/messages/answer/7611075)
describes Google account and emoji verification. Google can limit active
web clients. Another Messages for web tab may interrupt a connection.
The [mautrix client](https://github.com/mautrix/gmessages/blob/main/pkg/libgm/methods.go)
implements conversation creation, history, sending and reactions. Its
[send code](https://github.com/mautrix/gmessages/blob/main/pkg/connector/handlematrix.go)
also supports media, captions and forced RCS. The integration uses the
[pinned bridge dependency](../apps/messages-bridge/go.mod) already hosted with
Josh OS. Review [AGPL obligations](https://github.com/mautrix/gmessages/blob/main/LICENSE)
before distribution or network use.

This is an unofficial protocol. Google's [published OAuth scopes](https://developers.google.com/identity/protocols/oauth2/scopes)
do not provide a personal Messages inbox API. Login can require verification
that the client cannot complete. Google's protocol or account requirements
can change. The host is a trusted endpoint that can read messages. Google’s
encryption between messaging endpoints does not independently protect the
copy displayed in Josh OS.

## Alternatives investigated

- [TestRcsApp](https://android.googlesource.com/platform/packages/services/Telephony/+/master/testapps/TestRcsApp/)
  demonstrates Android's [IMS single registration](https://source.android.com/docs/core/connect/ims-single-registration)
  path. It depends on privileged platform integration and maintains its own
  message data. Becoming the default SMS app alone doesn't grant access to
  Google Messages history. A normal user-installed APK cannot assign itself
  the required privileged permissions.
- The [SMS provider](https://developer.android.com/reference/android/provider/Telephony.Sms)
  and [SmsManager](https://developer.android.com/reference/android/telephony/SmsManager)
  cover carrier messaging. Notification replies depend on an active
  notification and cannot address an entirely new number.
- [Beeper's Android provider](https://developers.beeper.com/android/content-providers/)
  documents sending to existing rooms. Its [Desktop API](https://developers.beeper.com/desktop-api-reference/resources/chats/methods/start/)
  offers chat creation but needs a running desktop client. Beeper's
  [Google Messages guidance](https://help.beeper.com/chat-networks/google-messages-getting-started-guide)
  also describes SMS fallback.
- [RCS for Business](https://developers.google.com/business-communications/rcs-business-messaging/guides/get-started/how-it-works)
  connects a business agent with customers. It doesn't grant access to
  personal chats or the owner's phone number.
