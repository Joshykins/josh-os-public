# Vault release security review

December 15, 2026. First-party review of the web client, Vault API, SQLite persistence,
workspace boundaries, backups and pnpm dependencies. Checks used disposable data.
No production credentials or customer data were used.

## Findings and fixes

| Priority | Finding | Change and verification |
| --- | --- | --- |
| High | An app session could replace an existing encrypted vault even while locked. | Each snapshot contains an independent random write token. An atomic SQLite update checks the previous token digest and revision, then rotates both. Tests cover a missing or wrong token, reuse, stale revisions and concurrent writes. |
| High | The production lockfile included advisories for ws and Zod. A moderate advisory also covered fflate. | Updated the runtime packages and affected build and test tooling. Checked the resolved lockfile with pnpm audit. |
| Medium | The app shell allowed framing and Vault writes relied on host-only origin checks. | The shell denies framing. Vault also checks the top-level window. Writes require an exact origin including scheme. The API rejects cross-site fetch metadata, URL or bearer credentials alone, and requests without its custom header. |
| Medium | Manual lock left other open tabs readable. Masking multiline secrets relied on browser CSS support. | Manual lock and key changes notify same-browser tabs. History navigation removes the session before the page freezes. Hidden multiline values stay out of the edit field until explicitly revealed. |

## Verification and residual risk

- Password and recovery unlock, rotation, corrupted ciphertext, key-slot substitution,
  backup restore, filtering and conflicts were checked locally. Browser checks used
  Chromium with dummy credentials. They covered requests, WebSocket frames, browser
  storage, locking, item edits and note moves.
- Vault uses Web Crypto. The password wrapping key uses PBKDF2-HMAC-SHA-256 with
  600,000 iterations. Use a long, unique master passphrase. Anyone with the ciphertext
  can attempt offline password guesses. Protect backups and the recovery code separately.
- The web app and its deployment pipeline are trusted. A compromised client can see
  secrets during unlock. An administrator with database access can roll back or delete
  snapshots. App sign-in remains necessary for initial enrollment. Set up Vault from
  a trusted device before using it for credentials.
- One unlock covers all workspaces. The switcher organizes data and supplies no
  per-company isolation. Clipboard history, screenshots and already unlocked devices
  can retain secrets. A password change cannot revoke previously downloaded backups.
  No secrets are intentionally exposed to MCP or the inbox. The wider application
  shares the browser origin.
- This review does not certify the native clients, host, deployment pipeline, or third-party
  integrations. It is not an independent audit.

## References

The review used OWASP guidance on [authenticated encryption](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html),
[password work factors](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html),
[request origin validation](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
and [framing defenses](https://cheatsheetseries.owasp.org/cheatsheets/Clickjacking_Defense_Cheat_Sheet.html).
