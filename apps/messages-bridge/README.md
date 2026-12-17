# Private Josh OS Messages bridge

Run one instance for one person on an always-on Linux host with persistent,
encrypted storage. The service hosts a private Synapse homeserver and the
[mautrix Google Messages connector](https://github.com/mautrix/gmessages).
It needs no Beeper account or desktop worker. The Pixel must stay online.
Use a computer for initial administration.

## Access and trust

The unofficial connector owns its Google login. Its private database contains
sensitive session material. Its access extends to the Google Messages account,
including conversations outside Josh OS. The host can see unfiltered content.
Keep the machine, its admin access, the login client and its backups private.
The upstream login uses a Google web session with broader access than a scoped
messaging grant. The owner must decide whether to trust that software and host
before linking. Do not paste Google account secrets into Josh OS, chat or config
files. If Google requires unsupported verification, leave the bridge disconnected.

The setup binds Matrix and the bridge provisioning interface to loopback. It
disables public signup, limits bridge permissions to one local owner, disables
federation destinations and leaves the automatic Matrix room allowlist empty.
The phone interface also binds to loopback. Only that interface belongs behind
an HTTPS reverse proxy accessible to the Pixel. Keep access logs free of
request bodies, authorization headers and responses. The phone credential
allows reading direct conversation data and initiating sends. Protect the
Pixel and revoke the link after a loss.

## Railway deployment with Josh OS

The root Dockerfile builds the connector and runs it with Synapse in the
existing Josh OS container. A separate Linux user owns `/data/messages`
on the same persistent volume. Keep one replica and back up that directory
privately with the rest of the volume. A deployment restarts all processes.
The supervisor restarts a failed bridge without restarting Josh OS. If
initialization stops partway through, inspect the private directory before
restoring it from backup. Never regenerate keys over an existing installation.

Use the Josh OS HTTPS origin as the bridge address. Only the two phone
POST routes and `GET /v1/healthz` reach the loopback phone listener. Railway checks
`/healthz` for Josh OS separately. An empty `JOSH_MESSAGES_PORT` disables
the bridge on the next deployment and leaves the data intact.

Skip the manual build, setup and Caddy steps below. For the one-time owner
registration and later phone commands, open a private Railway shell in the
Josh OS service and switch to the bridge account first.

```sh
cd /app/messages-bridge
exec setpriv --reuid=messages --regid=messages --clear-groups --no-new-privs \
  env -i PATH="$PATH" HOME=/data/messages JOSH_MESSAGES_HOME=/data/messages sh
```

Follow the owner registration and upstream sign-in steps below. Keep Matrix
and provisioning on loopback throughout setup. A successful health check
only confirms that the gateway is running.

## Build and test

Use Go 1.27.5, a C compiler with SQLite build support, Python 3.12, curl and
an isolated Python environment. Run these commands in this directory.

```sh
python3.12 -m venv .data/venv
. .data/venv/bin/activate
python -m pip install matrix-synapse==1.167.0
./build.sh
go test -race -tags goolm ./...
go vet -tags goolm ./...
./smoke.sh
```

The build script compiles the pinned AGPL connector with a synchronous event
observer. It works on a temporary copy, leaves the module cache untouched and
preserves the existing Matrix event handler. Use the script for release builds.
The smoke test needs free local ports 18008, 29336 and 29341. It creates an
isolated temporary instance and local owner, verifies login flow discovery
and checks that an unlinked Google account cannot authorize a phone. It
never submits Google credentials or sends a text. It deletes the test
instance on exit. The Go tests use a simulated phone for sends and reactions.

## Initialize a host

Run as an unprivileged service user. Set the same absolute
`JOSH_MESSAGES_HOME` for setup, startup and phone administration. It defaults
to `.data/private` here. Choose an empty directory on the private volume and
keep the path stable. An initialized directory must survive upgrades.

```sh
export JOSH_MESSAGES_HOME="$HOME/.local/share/josh-messages"
python setup.py
./start.sh
```

Keep the service running with the virtual environment on PATH. Use a process
supervisor for automatic restart. Run setup once.

## Register the owner and connect Google Messages

In a private terminal on the host with the same environment, create the
owner using the interactive prompt. Use a unique Matrix password.

```sh
register_new_matrix_user --no-admin -u owner -c "$JOSH_MESSAGES_HOME/homeserver.yaml" http://127.0.0.1:18008
```

The owner is a regular Matrix user with administration rights in this one
bridge. Matrix listens at `http://127.0.0.1:18008`. The upstream bridge base
is `http://127.0.0.1:29336`. Keep both local and use private forwarding for
remote administration. The upstream [bridge manager](https://github.com/mautrix/manager)
supports the provisioning API. Google sign-in and the matching emoji on the
Pixel take place outside Josh OS. Live Google authorization and device
compatibility still need verification. An ordinary Messages for web pairing
or a Beeper login cannot stand in for this separate account connection.

## HTTPS for standalone installations

Configure a dedicated HTTPS origin you control, with a certificate trusted by
the phone. This Caddy example assumes the proxy is on the same host. Replace
the example domain. Expose no Matrix, debug or administrative routes.

```caddyfile
messages.example.com {
    @phone path /v1/pair /v1/messages /healthz
    reverse_proxy @phone 127.0.0.1:29341
    respond 404
}
```

`GET /healthz` confirms the process is running. It discloses no login state.

## Enable the hosted Texts view

After connecting Google, follow [Hosted Texts](../../docs/google-messages.md#hosted-texts-on-every-device).
The server and bridge must share the same private filesystem. In the packaged
container, Node reaches the owner API through
`$JOSH_MESSAGES_HOME/phone/linked/linked.sock` with mode 0600. For a standalone
installation, run the two services under the same private account, set an
absolute `JOSH_MESSAGES_HOME` and the matching `JOSH_MESSAGES_PORT` for Node,
and install ffmpeg for WebM and Ogg recordings. Keep the socket private.
Do not proxy it externally.

The owner API under `/api/gm/` requires the signed-in Josh OS cookie and
checks the origin on writes. It rejects phone keys, bearer-only requests
and URL tokens. Enabling the view saves a grant bound to the current login
and pairing. Re-pairing requires a new grant. The linked directory stores
the grant and keyed send receipts for duplicate prevention. Media references
and short-lived pages stay in the bridge process. Protect the entire private
volume. Never run two replicas against the same Google login.

## Optional Pixel contact sync

1. Deploy the matching Josh OS server and web app. Install Android 0.2.10
   or later. The standard Android build supports this hosted link.
2. After the upstream account connects, run `./phone.sh invite` in a private
   terminal. The 16-character code is single-use and expires in five minutes.
3. Long-press Josh OS on the Pixel, choose **Google Messages**, enter the
   HTTPS origin and code, then choose **Connect and sync**. This opts in to
   importing recent history for eligible saved direct contacts. Stop automatic
   additions or exclude contacts from the same screen.
4. Check **Texts** for the RCS button. Compare history and transport with
   Google Messages before approving any live test. Check the phone's own SMS
   resend setting. For a lost pairing response, revoke the host grant before
   issuing another code.

The phone generates a random key and protects it with Android Keystore. The
gateway stores a digest bound to the one upstream login. It rejects browser
origins, account switches, unknown operations and replayed transaction IDs.
Keep the phone claim files with the database during restoration. Incoming
media references use device-specific authenticated encryption. The phone
applies contact and login-code filters before sync to the Josh OS server.

**Forget link** attempts remote revocation and removes local selections.
`./phone.sh revoke` invalidates the phone key and outstanding invitation on the
host. Removing the bridge in Google Messages under **Device pairing** is a
separate operation. Previously imported history remains in Josh OS.

## Pixel sync limits

Only saved one-to-one RCS conversations are eligible. Actions on reactions
target the most recent 100 messages. Incoming typing expires automatically.
A queued reaction updates only after a Google read confirms the new badge.
Lost replies remain unconfirmed. There is no automatic SMS retry in Josh OS.
Upstream protocol changes, verification challenges, phone availability and
Google's own resend settings remain outside the bridge's control.
