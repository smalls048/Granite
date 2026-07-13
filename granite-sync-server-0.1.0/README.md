# Granite Sync Server

Granite Sync is the standalone, zero-knowledge companion server for Granite Notes. It stores opaque vault identifiers, encrypted revisions, encrypted key envelopes, and encrypted attachment chunks. Note titles, note bodies, tags, filenames, and file contents are never decrypted by the server or its dashboard.

## Requirements

- Node.js 24 or newer
- A writable data directory
- HTTPS through a trusted reverse proxy for any remote deployment

The server has no third-party runtime dependencies.

If you received a `.tar.gz` release, compare it with the accompanying `.sha256` file before extracting it.

## Native quick start

```sh
node server.mjs init --data ./granite-sync-data
node server.mjs doctor --data ./granite-sync-data
node server.mjs serve --data ./granite-sync-data
```

Initialization prints the first administrator token once. Save it in a password manager. Open `http://127.0.0.1:4789/admin` and sign in with that token.

Run `node server.mjs --help` for every command and environment-variable override. To add or rotate an administrator token:

```sh
node server.mjs admin-token --data ./granite-sync-data --label "Laptop administrator"
node server.mjs admin-token --data ./granite-sync-data --label "Replacement" --revoke-existing
```

## Docker quick start

```sh
docker compose up -d
docker compose logs granite-sync
```

On the first start, the administrator token appears once in the container logs. The compose file binds the dashboard to loopback by default and persists encrypted state in the `granite-sync-data` volume.

## Remote deployment

Do not expose the default plain-HTTP listener directly to the internet. Put it behind a trusted HTTPS reverse proxy and configure these values before enrolling clients:

```sh
export GRANITE_HOST=0.0.0.0
export GRANITE_PUBLIC_URL=https://sync.example.com
export GRANITE_ALLOWED_ORIGINS=https://notes.example.com
node server.mjs serve --data ./granite-sync-data
```

`GRANITE_ALLOWED_ORIGINS` is a comma-separated allowlist of exact Granite app origins. The dashboard must be opened at `GRANITE_PUBLIC_URL/admin`.

Minimal Caddy configuration:

```caddyfile
sync.example.com {
  reverse_proxy 127.0.0.1:4789
}
```

Keep the server bound to loopback when the reverse proxy runs on the same host. If it runs in a container network, restrict the published port with firewall rules.

## Data and backups

The data directory contains:

- `config.json` — server configuration; mode `0600`
- `granite.db` — SQLite metadata and ciphertext envelopes
- `blobs/` — encrypted attachment chunks
- `backups/` — consistent backups created from the dashboard

Back up the entire data directory. Dashboard backups capture SQLite and blob storage together, but they are not automatically copied off the server. Test restoration on a separate machine periodically.

## Operations

```sh
# Validate configuration, permissions, SQLite integrity, and admin access
node server.mjs doctor --data ./granite-sync-data

# Graceful foreground service
node server.mjs serve --data ./granite-sync-data

# Override configuration without editing config.json
GRANITE_PORT=4790 node server.mjs serve --data ./granite-sync-data
```

The process handles `SIGINT` and `SIGTERM` gracefully. Use a service manager such as systemd, Docker, or another supervisor with automatic restart and log rotation.

## Security boundary

The dashboard can manage server availability, invitations, quotas, devices, audit events, and ciphertext backups. It cannot recover a forgotten vault passphrase or recovery key. Device revocation blocks future server access but cannot erase plaintext already downloaded to that device.

See `SECURITY.md` for the deployment checklist and `SYNC_ARCHITECTURE.md` in the full Granite source distribution for the protocol threat model.
