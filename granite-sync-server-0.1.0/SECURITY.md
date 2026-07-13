# Granite Sync security guidance

Granite Sync is designed as an untrusted, opaque storage service. A server compromise should not reveal vault plaintext, but an attacker controlling the server can still delete data, withhold updates, replay old encrypted state, observe timing and approximate sizes, or deny service.

## Deployment checklist

- Use Node.js 24 or newer and install security updates promptly.
- Use HTTPS with a trusted certificate for every non-local deployment.
- Keep the sync listener private behind a reverse proxy or firewall.
- Set `publicUrl` to the exact external HTTPS origin.
- Allow only the exact Granite app origins that require access.
- Store administrator tokens in a password manager; rotate suspected tokens with `admin-token --revoke-existing`.
- Protect the data directory as sensitive infrastructure data even though vault content is encrypted.
- Copy backups off-host, encrypt backup media, and test restores.
- Review the audit log and active device list periodically.
- Keep recovery keys offline and separate from server backups.

Do not add analytics, request-body logging, or reverse-proxy body capture in front of the service. Authorization and invitation headers are secrets even though uploaded vault content is encrypted.

## Reporting issues

Share suspected vulnerabilities privately with the person or organization that distributed your Granite build. Include the server version, deployment topology, reproduction steps, and whether credentials or stored data may have been exposed. Do not include real administrator tokens, vault tokens, recovery keys, or plaintext notes.

