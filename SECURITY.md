# Running your own instance

Josh OS is a single-owner application. Use a separate server and a fresh volume for
each owner. Anyone who controls the deployment can change the code sent to your
browser, including the code that opens your vault.

## Before exposing a server

1. Build from a reviewed revision. Deploy the Dockerfile with persistent storage
   mounted at `/data`. Restrict access to that volume and its backups.
2. Set `JOSH_OS_TOKEN` in your host's secret manager. Generate a unique random
   value, for example with `openssl rand -hex 32`. Keep it out of source code,
   URLs, images, screenshots and logs. Use HTTPS. The production cookie requires it.
3. Use a proxy that preserves the request host and WebSocket upgrades. Only enable
   Railway's environment settings behind Railway's edge. Local development has a
   known password and belongs on loopback.
4. Use a protected deployment branch and give deploy access only to trusted
   maintainers. Keep preview builds away from production credentials and storage.
5. Check that `/healthz` returns 200 and a signed-out `/api/session` returns 401.
   Configure Vault on a trusted device and store its recovery code separately.

## Optional integrations

- Set `JOSH_OS_URL` at web build time to the exact HTTPS origin of your instance,
  without a trailing slash, to bind the Chrome companion to that site. The Docker
  build can also use Railway's public domain. Without a host it uses a reserved
  example domain. Rebuild and reinstall the companion after changing domains.
- Set `JOSH_OS_URL` for the Windows Beeper worker in the account running it.
  Use a scoped pairing credential. Keep local token files out of Git.
- The [Android guide](apps/android/README.md) covers your own signing certificate
  and update publisher. Keep signing keys on the release machine.
- Enable [AI webhooks](docs/ai.md) only for a trusted HTTPS receiver. Configure
  signature verification and a separate agent token. Treat agent access as
  sensitive. It can read notes and messages and make changes.
- Connecting a [messaging bridge](apps/messages-bridge/README.md) gives your
  server access to messages and session data. Keep its storage private.
- Only install trusted, reviewed HTML and scripts under `JOSH_OS_ARTWORK`.
  They run on your app's origin. Leave it empty to skip optional Studio content.

## Access and recovery

Devices can retain offline copies. Treat shared note and attachment URLs like
credentials. The Vault has its own password, but the other app data uses the
server's storage protections. Review the [Vault security notes](docs/vault-security.md)
before storing sensitive information. This snapshot has no independent audit.

If an owner secret leaks, rotate it and restart the service to invalidate its
cookies and close active connections. Revoke affected device, bridge and agent
credentials separately. Keep sensitive reports, real data and logs out of public issues.
