# Granite 1.0

Granite is a local-first notes and project workspace with Markdown-compatible storage, an offline-capable web app, a standalone Electron client, and an optional zero-knowledge sync server. Notes are saved on the device first. When sync is enabled, the client encrypts notes and attachments before sending them to the server.

The server can also host the Granite web app and its administration dashboard. A server is optional: the browser and desktop clients can be used as standalone local notes apps.

> **Project status:** Granite 1.0 is suitable for self-hosting and evaluation. Make independent backups and review [SECURITY.md](./SECURITY.md) before exposing a server publicly. The included security review is a first-party review, not an independent audit.

## Features

- Local-first notes, attachments, autosave, snapshots, archive, trash, and full vault export
- Markdown editing with live block-aware formatting, slash commands, wiki links, backlinks, properties, templates, and nested folders
- Full-text search across notes and supported attachments, saved searches, tags, tasks, and command palette actions
- Journal calendar, daily notes, prompts, reusable journal templates, and reflection layouts
- Project spaces with customizable dashboards, files, activity, milestones, timelines, pinned resources, and taskboards
- Task management with due dates, priorities, subtasks, filters, progress columns, and embedded Trello-style boards
- Photo frames, image sizing, galleries, PDF viewing, CSV and DOCX previews, maps, and sandboxed webpage embeds
- Themes, focus mode, keyboard shortcuts, accessibility controls, responsive mobile layout, and installable PWA support
- Optional Electron desktop client that does not require a local web server
- End-to-end encrypted multi-device sync, encrypted attachments, device revocation, offline queues, and conflict handling
- Expiring encrypted read-only links whose decryption keys remain in URL fragments
- Hosted web client, username/password accounts, optional private-app gate, quotas, garbage collection, scheduled backups, and remote WebUI administration
- Recovery-key-encrypted portable server backups that can be restored to another Granite server instance

## Choose how to run Granite

| Mode | Server required | Best for |
| --- | --- | --- |
| Browser development app | No | Trying Granite or developing the interface |
| Electron desktop client | No | A standalone offline desktop notes app |
| Hosted web app with sync | Yes | Accessing one encrypted vault from several devices |
| Desktop plus sync server | Yes | Offline desktop use with encrypted multi-device synchronization |

## Requirements

For source development and native server use:

- Node.js 24 or newer
- npm 11 or a compatible npm version
- A current Chromium, Firefox, or Safari browser

For the recommended self-hosted deployment:

- Docker Engine with Docker Compose v2
- A 64-bit Linux host; Raspberry Pi 4/5 with a 64-bit operating system is supported
- A reserved LAN address for the server
- For public-IP HTTPS: a real public IPv4 address and control of router port forwarding

Clone the repository and install exact dependencies:

```sh
git clone YOUR_REPOSITORY_URL
cd Granite
npm ci
```

## Quick start: local browser app

Start the Vite development server:

```sh
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Granite stores the local vault in that browser profile's IndexedDB. No sync server is started by this command.

Build and preview the production web app:

```sh
npm run build
npm run preview
```

The production files are generated in `dist/`. Do not commit this directory; deployments and release scripts rebuild it from source.

## Quick start: Electron desktop app

Run the desktop app during development:

```sh
npm run desktop:start
```

Electron loads the compiled app directly; it does not start a public web server. Choose **Continue without a server** to use Granite entirely locally. Later, open **Saved locally** in the lower-left profile area or **Vault tools → Encrypted sync** to connect it to a Granite server.

Build desktop packages:

```sh
npm run desktop:package
npm run desktop:make
```

Forge writes unpacked applications and distributable archives to `out/`. Build on each target operating system for that platform. Public macOS and Windows releases should be signed using the publisher's own certificates; local macOS builds receive an ad-hoc signature when no signing identity is configured.

Local desktop data normally lives in:

- macOS: `~/Library/Application Support/Granite`
- Windows: `%APPDATA%\Granite`
- Linux: `~/.config/Granite`

Use **Vault tools → Export complete vault** for a portable copy; do not rely only on the application-profile directory.

## Recommended server setup: Docker and public-IP HTTPS

This deployment runs two containers:

- `granite-sync`: encrypted sync API, hosted app authentication, setup UI, and administrator dashboard
- `granite-gateway`: Nginx, the hosted web app, and automatic trusted HTTPS certificate provisioning

The Dockerfiles build the web app themselves, so a clean Git clone does not require a pre-existing `dist/` directory.

### 1. Prepare the server

Install a 64-bit operating system, Docker Engine, and the Docker Compose plugin. Give the server a reserved address in the router, such as `192.168.1.50`.

Clone Granite on the server:

```sh
git clone YOUR_REPOSITORY_URL
cd Granite
cp .env.example .env
```

If setup will be completed in a browser on the server itself, leave this in `.env`:

```text
GRANITE_SETUP_BIND=127.0.0.1
```

If setup will be completed from another device on the same home network, replace it with the server's reserved LAN address:

```text
GRANITE_SETUP_BIND=192.168.1.50
```

Never use a public address for `GRANITE_SETUP_BIND`, and never forward port `4789` through the router.

### 2. Configure the router

For public-IP HTTPS, forward these ports to the server's reserved LAN address:

| External port | Protocol | Internal port |
| --- | --- | --- |
| 80 | TCP | 80 |
| 443 | TCP | 443 |

UDP forwarding is not required. Port 80 is needed for certificate validation and HTTPS redirection; port 443 serves the app, API, and dashboard.

Confirm that the router's WAN address is a genuine public IPv4 address. If it differs from the public address reported by an external IP-checking service, or is within a carrier-grade NAT range, ask the ISP for a public address or use a hostname/tunnel deployment instead.

### 3. Start Granite

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 granite-sync
```

The first log contains a one-time setup token beginning with `gr_setup_`. Open one of:

```text
http://127.0.0.1:4789/setup
http://192.168.1.50:4789/setup
```

Use the address matching `GRANITE_SETUP_BIND`. If the page cannot connect, verify that both containers are running, the LAN address is correct, and the host firewall allows LAN TCP access to port 4789 during setup.

### 4. Complete the setup wizard

Enter:

1. The one-time setup token from the log
2. The server's external public IPv4 address
3. A working email address for certificate-expiry notices
4. Exact Granite application origins that may connect to this server

For a locally developed browser client, an origin is `http://127.0.0.1:4173` or `http://localhost:4173`. Do not enter a laptop's arbitrary LAN address unless Granite is actually served from that exact origin. The Electron origin `https://granite.local` is permitted automatically. The hosted app on the Granite server uses the configured server origin.

The wizard shows an administrator token once. Save it immediately in a password manager. Wait for the wizard to report that trusted HTTPS is active.

The completed installation is available at:

```text
https://YOUR_PUBLIC_IP/          Hosted Granite app
https://YOUR_PUBLIC_IP/admin     Administration dashboard
https://YOUR_PUBLIC_IP/health    Health status JSON
```

A response such as `{"status":"ok","version":"1.0.0"}` from `/health` means the server is working; it is not an error page.

### 5. Create the first account and encrypted vault

1. Sign in to `/admin` using the administrator token.
2. Create a one-use **account invitation**.
3. Open the Granite app and choose **Encrypted sync → Create an account**.
4. Enter the server URL, invitation, a username, and an account password of at least 12 characters.
5. Create an encrypted vault and choose a separate strong vault passphrase.
6. Save the displayed vault recovery key offline. It is not replaceable by the account password.

The account password authenticates the user and discovers their vaults. It does not encrypt note content. The vault passphrase or recovery key unlocks the encrypted vault key.

On another device, sign in with the same account, select the existing vault, and unlock it with the vault passphrase or recovery key. Do not create a second vault unless a separate workspace is intended.

### 6. Optional hosted-app lock

The administrator dashboard can restrict the hosted notes interface to one Granite account. Select the intended account as **Hosted app owner**, then enable **Private hosted app**. This gate protects new web sessions but cannot remotely delete plaintext already stored by an offline PWA or desktop client.

## Native server setup without Docker

Native mode is useful for local development or when HTTPS is supplied by an existing trusted reverse proxy.

```sh
npm ci
npm run build
npm run server:init -- --data ./granite-sync-data
npm run server:doctor -- --data ./granite-sync-data
npm run server -- --data ./granite-sync-data
```

Initialization prints the first administrator token once. By default the service listens on `127.0.0.1:4789` and serves the app and dashboard at [http://127.0.0.1:4789](http://127.0.0.1:4789).

Plain HTTP on a LAN or the public internet is not a supported production deployment. Browser encryption features require a secure context, and credentials must be protected in transit.

For a hostname behind Caddy or another trusted proxy:

```sh
GRANITE_HOST=127.0.0.1 \
GRANITE_PUBLIC_URL=https://sync.example.com \
GRANITE_ALLOWED_ORIGINS=https://sync.example.com,http://127.0.0.1:4173 \
npm run server -- --data ./granite-sync-data
```

Example Caddy configuration:

```caddyfile
sync.example.com {
  reverse_proxy 127.0.0.1:4789
}
```

Run `node server.mjs --help` for all native commands and overrides.

## Connecting an existing desktop or browser client

Open **Encrypted sync**, enter the exact HTTPS server origin without `/admin` or another path, and sign in. Granite saves every edit locally before adding it to the encrypted outbox. If the network is unavailable, changes remain queued and synchronize when the server becomes reachable and the vault is unlocked.

When attaching an older invite-based vault to a username/password account, use **Add vault to account** from an already-authorized device. This preserves the vault and its encryption keys.

## Updating a Docker server

Before updating, create a server backup and download an encrypted portable copy from the dashboard.

From the same deployment directory and Compose project:

```sh
git pull
docker compose up -d --build --force-recreate
docker compose ps
```

Do not run `docker compose down -v`; the `-v` option deletes the encrypted data and certificate volumes. If the deployment directory changes, reuse the original Compose project name:

```sh
docker compose -p YOUR_ORIGINAL_PROJECT_NAME up -d --build --force-recreate
```

## Data, backups, and restoration

Docker stores persistent state in named volumes:

- `granite-sync-data`: configuration, SQLite metadata, encrypted revisions, encrypted blobs, and scheduled backups
- `granite-gateway-state`: setup and certificate status exchange
- `granite-certificates`: HTTPS certificates and renewal state
- `granite-acme-webroot`: certificate-validation files

Inside the sync container, `/data/backups` contains scheduled server backups. These remain on the server and are not an off-site backup.

Use the administrator dashboard to:

1. Create a consistent server backup.
2. Choose **Encrypted download** and select a vault recovery key to protect the portable archive.
3. Save the resulting `.granitebackup` file away from the server.
4. On any Granite server instance, open the restore/import tool, supply the same recovery key, upload the archive, review the staged import, and explicitly choose **Restore**.

The recovery key encrypts the portable server archive in the administrator's browser. It does not give the server access to vault plaintext, and each restored vault still requires its own vault credentials to unlock on a client.

Test restoration on a separate instance periodically. Also export important local vaults from the Granite client.

## Read-only sharing and embedded content

Read-only links are encrypted on the sharing device. The server receives ciphertext; the 256-bit snapshot key is stored after `#` in the URL and is not sent in the HTTP request. Anyone with the complete link can read the snapshot until it expires or is revoked.

When creating a share, Granite can include referenced attachments in the encrypted snapshot up to the displayed limit. Existing links are immutable snapshots: recreate a link to include later edits or files.

Web embeds use sandboxed iframes. Some websites deliberately prohibit iframe embedding with Content Security Policy or `X-Frame-Options`; Granite cannot override that policy and displays an external-open link instead.

## Useful commands

```sh
# Source and production-build validation
npm run check
npm run build

# Focused smoke tests
npm run test:ui-foundation
npm run test:editor
npm run test:release-order
npm run test:journal
npm run test:taskboard
npm run test:project
npm run test:pwa
npm run test:sync-conflicts
npm run test:desktop

# Server and deployment tests
npm run test:server
npm run test:setup
npm run test:gateway
npm run test:server-release
npm run test:backup-crypto
npm run test:recovery-key

# Build a server-only release archive
npm run package:server
```

Generated builds are written to `dist/`, `out/`, and `release/`. They are intentionally ignored by Git.

## Troubleshooting

### The setup page cannot be reached

- Confirm `docker compose ps` reports both containers as running.
- Check `docker compose logs --tail=150 granite-sync`.
- Ensure `.env` contains the server's actual reserved LAN address when connecting from another machine.
- Do not browse to `127.0.0.1` from a different computer; that address always means the computer running the browser.
- Allow TCP port 4789 only on the local network while setup is incomplete.

### The public website does not load

- Check `docker compose logs --tail=150 granite-gateway`.
- Verify TCP ports 80 and 443 are forwarded to the correct LAN address.
- Confirm another router service is not already using those ports.
- Check whether the ISP uses CGNAT or blocks inbound port 80.

### Gateway permission errors

The current Compose deployment uses a shared named volume with compatible container permissions. Run `docker compose up -d --build --force-recreate` from the correct project directory. Do not replace the `/gateway` named volume with a restrictive host bind mount.

### Encryption fails or the crypto worker returns 404

- Deploy the complete current build rather than copying only individual JavaScript files.
- Remove stale files only from generated `dist/`, then rebuild with `npm run build`.
- Reload the PWA after the update prompt, or clear only the application cache—not IndexedDB vault data.
- Use HTTPS except on `localhost`/`127.0.0.1`.

### A device cannot unlock an existing vault

Account passwords and vault passphrases serve different purposes. Select the existing vault and enter its vault passphrase or recovery key. Recovery keys are not one-use. Do not delete local application data until a verified backup exists.

### Sync reports a changed revision

Run the same current client version on every device, pull before editing a stale copy, and avoid keeping several old browser tabs editing the same note. Granite's sync conflict tests can be run with `npm run test:sync-conflicts`.

## Security model

Notes and note metadata use authenticated XChaCha20-Poly1305 envelopes. Attachments use authenticated secret-stream chunks prepared on the client. Vault root keys remain in a dedicated client crypto worker. Protocol 2 devices sign mutating requests with device-specific Ed25519 keys.

The server can observe account identifiers, timing, approximate sizes, and operational metadata. A compromised server can delete, withhold, or replay ciphertext and deny service; zero-knowledge storage does not prevent those attacks. Protect administrator credentials, keep off-site encrypted backups, use trusted HTTPS, and review active devices and audit events.

See:

- [SECURITY.md](./SECURITY.md) — deployment and incident-reporting guidance
- [SECURITY_REVIEW.md](./SECURITY_REVIEW.md) — first-party cryptographic/security review
- [SYNC_ARCHITECTURE.md](./SYNC_ARCHITECTURE.md) — protocol, key hierarchy, conflict model, and threat model
- [SERVER_README.md](./SERVER_README.md) — server-specific operational detail
- [DESKTOP_README.md](./DESKTOP_README.md) — desktop packaging and storage notes
- [PI_DEPLOYMENT.md](./PI_DEPLOYMENT.md) — concise Raspberry Pi update checklist
- [EXTENSIONS.md](./EXTENSIONS.md) — constrained command and slash-command extension API
- [CONTRIBUTING.md](./CONTRIBUTING.md) — contribution workflow

## Repository layout

```text
desktop/                 Electron main process
public/                  PWA manifest, icons, service worker, and shared-note viewer
scripts/                 Build, release, and smoke-test scripts
server-admin/            Remote administrator dashboard
server-app-login/        Optional hosted-app login gate
server-setup/            First-time server setup interface
app.js                   Main client application and UI behavior
vault.js                 IndexedDB vault, attachments, snapshots, and outbox
sync.js                  Encrypted synchronization client
sync-crypto-worker.js    Isolated vault-key and encryption operations
server.mjs               Standalone sync/API/hosted-app server
setup.mjs                First-run setup service
gateway-entrypoint.py    HTTPS gateway and certificate automation
compose.yaml             Two-container self-hosted deployment
Dockerfile*              Source-build and prebuilt-release container recipes
```

## Repository hygiene and publishing

The ignore rules exclude dependencies, generated releases, local databases, server data, environment files, logs, certificates, and backup archives. Before publishing a fork:

1. Run the tests listed above.
2. Search the complete Git history—not only the current files—for secrets and private data.
3. Select and add an explicit software license. This repository does not currently declare one, so no reuse rights should be assumed.
4. Configure a private security-reporting contact for the public repository.
5. Publish generated desktop/server archives as platform release assets rather than committing them to source control.
