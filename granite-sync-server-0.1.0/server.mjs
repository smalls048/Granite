#!/usr/bin/env node
import { createServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, createReadStream, cpSync, chmodSync, accessSync, constants as fsConstants } from "node:fs";
import { resolve, join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.1.0";
const startedAt = Date.now();
const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const args = process.argv.slice(2);
const commands = new Set(["init", "serve", "admin-token", "doctor"]);
const command = commands.has(args[0]) ? args[0] : "serve";
const optionArgs = commands.has(args[0]) ? args.slice(1) : args;
const arg = (name, fallback) => {
  const index = optionArgs.indexOf(`--${name}`);
  return index >= 0 && optionArgs[index + 1] && !optionArgs[index + 1].startsWith("--") ? optionArgs[index + 1] : fallback;
};
const flag = (name) => optionArgs.includes(`--${name}`);
const dataDir = resolve(arg("data", process.env.GRANITE_DATA_DIR || "./granite-sync-data"));
const configPath = join(dataDir, "config.json");
const dbPath = join(dataDir, "granite.db");
const blobsDir = join(dataDir, "blobs");
const backupsDir = join(dataDir, "backups");

const now = () => Date.now();
const token = (bytes = 32) => randomBytes(bytes).toString("base64url");
const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a)); const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
};
const idPattern = /^[A-Za-z0-9_-]{12,128}$/;
const validId = (value) => typeof value === "string" && idPattern.test(value);
const jsonText = (value) => JSON.stringify(value);
const parseJSON = (value, fallback = null) => { try { return JSON.parse(value); } catch { return fallback; } };

function defaultConfig() {
  return {
    host: "127.0.0.1",
    port: 4789,
    publicUrl: "http://127.0.0.1:4789",
    allowedOrigins: ["http://localhost:4173", "http://127.0.0.1:4173"],
    registrationOpen: true,
    maintenanceMode: false,
    defaultQuotaBytes: 5 * 1024 * 1024 * 1024,
    maxRevisionBytes: 1024 * 1024,
    maxChunkBytes: 8 * 1024 * 1024,
    sessionHours: 12,
  };
}

function usage() {
  console.log(`Granite Sync ${VERSION}

Usage:
  node server.mjs init [options]                 Initialize a data directory
  node server.mjs serve [options]                Start the sync server
  node server.mjs admin-token [options]          Create an administrator token
  node server.mjs doctor [options]               Validate configuration and storage

Options:
  --data <path>            Data directory (or GRANITE_DATA_DIR)
  --host <address>         Listen address (or GRANITE_HOST)
  --port <number>          Listen port (or GRANITE_PORT)
  --public-url <url>       Browser-facing HTTPS URL (or GRANITE_PUBLIC_URL)
  --allowed-origins <csv>  App origins allowed by CORS (or GRANITE_ALLOWED_ORIGINS)
  --label <text>           Label for a new administrator token
  --revoke-existing        Revoke existing admin tokens when creating a new one
  --help                   Show this help
  --version                Show the version`);
}

if (args.includes("--help") || args.includes("-h")) { usage(); process.exit(0); }
if (args.includes("--version") || args.includes("-v")) { console.log(VERSION); process.exit(0); }
if (args[0] && !args[0].startsWith("-") && !commands.has(args[0])) { console.error(`Unknown command: ${args[0]}\n`); usage(); process.exit(1); }

const { DatabaseSync, backup: sqliteBackup } = await import("node:sqlite");

function configWithOverrides(base) {
  const configuredOrigins = arg("allowed-origins", process.env.GRANITE_ALLOWED_ORIGINS);
  return {
    ...base,
    host: arg("host", process.env.GRANITE_HOST || base.host),
    port: Number(arg("port", process.env.GRANITE_PORT || base.port)),
    publicUrl: arg("public-url", process.env.GRANITE_PUBLIC_URL || base.publicUrl).replace(/\/$/, ""),
    allowedOrigins: configuredOrigins ? configuredOrigins.split(",").map((value) => value.trim()).filter(Boolean) : base.allowedOrigins,
  };
}

function validateConfig(config) {
  if (typeof config.host !== "string" || !config.host.trim()) throw new Error("config.host must be a listen address");
  if (!Number.isSafeInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error("config.port must be an integer from 1 to 65535");
  let publicUrl;
  try { publicUrl = new URL(config.publicUrl); } catch { throw new Error("config.publicUrl must be a valid HTTP or HTTPS URL"); }
  if (!["http:", "https:"].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password) throw new Error("config.publicUrl must be an HTTP or HTTPS origin without credentials");
  if (publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) throw new Error("config.publicUrl must not include a path, query, or fragment");
  if (!Array.isArray(config.allowedOrigins) || !config.allowedOrigins.length) throw new Error("config.allowedOrigins must contain at least one app origin");
  config.allowedOrigins.forEach((origin) => {
    let parsed; try { parsed = new URL(origin); } catch { throw new Error(`Invalid allowed origin: ${origin}`); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin) throw new Error(`Allowed origin must be an exact HTTP or HTTPS origin: ${origin}`);
  });
  for (const key of ["defaultQuotaBytes", "maxRevisionBytes", "maxChunkBytes", "sessionHours"]) {
    if (!Number.isFinite(config[key]) || config[key] <= 0) throw new Error(`config.${key} must be a positive number`);
  }
  return config;
}

function ensureLayout() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
  mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
}

function loadConfig() {
  if (!existsSync(configPath)) return null;
  return { ...defaultConfig(), ...parseJSON(readFileSync(configPath, "utf8"), {}) };
}

function saveConfig(config) {
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(configPath, 0o600);
}

function openDatabase() {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_tokens (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER);
    CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, csrf_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, remote_address TEXT);
    CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER);
    CREATE TABLE IF NOT EXISTS device_invites (id TEXT PRIMARY KEY, vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER);
    CREATE TABLE IF NOT EXISTS vaults (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, quota_bytes INTEGER NOT NULL, used_bytes INTEGER NOT NULL DEFAULT 0, disabled_at INTEGER);
    CREATE TABLE IF NOT EXISTS vault_tokens (id TEXT PRIMARY KEY, vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER);
    CREATE TABLE IF NOT EXISTS devices (id TEXT NOT NULL, vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, public_key TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER, PRIMARY KEY(vault_id,id));
    CREATE TABLE IF NOT EXISTS key_envelopes (vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, envelope_id TEXT NOT NULL, envelope_type TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(vault_id,envelope_id));
    CREATE TABLE IF NOT EXISTS revisions (vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, object_id TEXT NOT NULL, revision_id TEXT NOT NULL, parents TEXT NOT NULL, envelope TEXT NOT NULL, ciphertext_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(vault_id,revision_id));
    CREATE INDEX IF NOT EXISTS revisions_object ON revisions(vault_id,object_id,created_at);
    CREATE TABLE IF NOT EXISTS object_heads (vault_id TEXT NOT NULL, object_id TEXT NOT NULL, revision_id TEXT NOT NULL, PRIMARY KEY(vault_id,object_id,revision_id));
    CREATE TABLE IF NOT EXISTS change_log (sequence INTEGER PRIMARY KEY AUTOINCREMENT, vault_id TEXT NOT NULL, object_id TEXT NOT NULL, revision_id TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS change_vault_sequence ON change_log(vault_id,sequence);
    CREATE TABLE IF NOT EXISTS blob_chunks (vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, blob_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, size INTEGER NOT NULL, storage_key TEXT NOT NULL, etag TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(vault_id,blob_id,chunk_index));
    CREATE TABLE IF NOT EXISTS blob_commits (vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE, blob_id TEXT NOT NULL, chunk_count INTEGER NOT NULL, total_bytes INTEGER NOT NULL, header TEXT NOT NULL, manifest TEXT NOT NULL, committed_at INTEGER NOT NULL, PRIMARY KEY(vault_id,blob_id));
    CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, outcome TEXT NOT NULL, remote_address TEXT, details TEXT);
    CREATE INDEX IF NOT EXISTS audit_created ON audit_log(created_at DESC);
  `);
  return db;
}

function initialize() {
  ensureLayout();
  const config = validateConfig(configWithOverrides(loadConfig() || defaultConfig()));
  saveConfig(config);
  const db = openDatabase();
  const existing = db.prepare("SELECT COUNT(*) AS count FROM admin_tokens WHERE revoked_at IS NULL").get().count;
  let adminToken = null;
  if (!existing) {
    adminToken = `gr_admin_${token()}`;
    db.prepare("INSERT INTO admin_tokens(id,token_hash,label,created_at) VALUES(?,?,?,?)").run(token(16), hash(adminToken), "Initial administrator", now());
  }
  db.close();
  console.log(`Granite Sync initialized in ${dataDir}`);
  if (adminToken) {
    console.log("Save this administrator token now; it will not be shown again:");
    console.log(adminToken);
  } else console.log("An administrator token already exists.");
}

function createAdminToken() {
  if (!existsSync(configPath)) throw new Error(`Server is not initialized. Run: node server.mjs init --data ${dataDir}`);
  validateConfig(loadConfig());
  const db = openDatabase();
  const raw = `gr_admin_${token()}`;
  const label = String(arg("label", "Administrator token")).trim().slice(0, 80) || "Administrator token";
  db.exec("BEGIN IMMEDIATE");
  try {
    if (flag("revoke-existing")) {
      db.prepare("UPDATE admin_tokens SET revoked_at=? WHERE revoked_at IS NULL").run(now());
      db.exec("DELETE FROM admin_sessions");
    }
    db.prepare("INSERT INTO admin_tokens(id,token_hash,label,created_at) VALUES(?,?,?,?)").run(token(16), hash(raw), label, now());
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  db.close();
  console.log(`Administrator token created (${label}). Save it now; it will not be shown again:`);
  console.log(raw);
}

function doctor() {
  if (!existsSync(configPath)) throw new Error(`Missing ${configPath}. Initialize the server first.`);
  const config = validateConfig(configWithOverrides(loadConfig()));
  ensureLayout();
  accessSync(dataDir, fsConstants.R_OK | fsConstants.W_OK);
  accessSync(blobsDir, fsConstants.R_OK | fsConstants.W_OK);
  accessSync(backupsDir, fsConstants.R_OK | fsConstants.W_OK);
  const db = openDatabase();
  const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
  const admins = db.prepare("SELECT COUNT(*) count FROM admin_tokens WHERE revoked_at IS NULL").get().count;
  db.close();
  if (integrity !== "ok") throw new Error(`SQLite integrity check failed: ${integrity}`);
  if (!admins) throw new Error("No active administrator token exists");
  console.log(`Granite Sync ${VERSION} doctor: OK`);
  console.log(`Data: ${dataDir}`);
  console.log(`Listen: ${config.host}:${config.port}`);
  console.log(`Public URL: ${config.publicUrl}`);
  if (!config.publicUrl.startsWith("https://") && !["127.0.0.1", "localhost", "::1"].includes(config.host)) {
    console.warn("Warning: remote deployments should use an HTTPS publicUrl behind a trusted TLS reverse proxy.");
  }
}

if (command === "init") {
  try { initialize(); process.exit(0); } catch (error) { console.error(`Initialization failed: ${error.message}`); process.exit(1); }
}

if (command === "admin-token") { try { createAdminToken(); process.exit(0); } catch (error) { console.error(`Could not create administrator token: ${error.message}`); process.exit(1); } }
if (command === "doctor") { try { doctor(); process.exit(0); } catch (error) { console.error(`Granite Sync doctor: FAILED\n${error.message}`); process.exit(1); } }

if (!existsSync(configPath)) {
  console.error(`Server is not initialized. Run: node server.mjs init --data ${dataDir}`);
  process.exit(1);
}

ensureLayout();
let config;
try { config = validateConfig(configWithOverrides(loadConfig())); }
catch (error) { console.error(`Invalid server configuration: ${error.message}`); process.exit(1); }
const db = openDatabase();
const loginAttempts = new Map();

function audit(actor, action, target, outcome, req, details = null) {
  db.prepare("INSERT INTO audit_log(created_at,actor,action,target,outcome,remote_address,details) VALUES(?,?,?,?,?,?,?)")
    .run(now(), actor, action, target || null, outcome, req?.socket?.remoteAddress || null, details ? jsonText(details) : null);
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader("Cache-Control", "no-store");
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && config.allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Granite-Device, X-Granite-Protocol");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, HEAD, OPTIONS");
    res.setHeader("Access-Control-Max-Age", "600");
  }
}

function sendJSON(res, status, value) {
  securityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

function error(res, status, code, message) { sendJSON(res, status, { error: { code, message } }); }

async function readBody(req, limit, asBuffer = false) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) { const err = new Error("Request body is too large"); err.status = 413; throw err; }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (asBuffer) return buffer;
  if (!buffer.length) return {};
  try { return JSON.parse(buffer.toString("utf8")); }
  catch { const err = new Error("Invalid JSON body"); err.status = 400; throw err; }
}

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((item) => item.trim()).filter(Boolean).map((item) => {
    const index = item.indexOf("="); return [item.slice(0, index), decodeURIComponent(item.slice(index + 1))];
  }));
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(config.publicUrl).origin; } catch { return false; }
}

function adminSession(req, requireCsrf = false) {
  const raw = cookies(req).granite_admin;
  if (!raw) return null;
  const session = db.prepare("SELECT * FROM admin_sessions WHERE token_hash=? AND expires_at>?").get(hash(raw), now());
  if (!session) return null;
  if (requireCsrf && (!originAllowed(req) || !safeEqual(session.csrf_hash, hash(req.headers["x-csrf-token"] || "")))) return null;
  db.prepare("UPDATE admin_sessions SET last_seen_at=? WHERE id=?").run(now(), session.id);
  return session;
}

function bearer(req) {
  const match = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  return match?.[1] || null;
}

function inviteBearer(req) {
  const match = String(req.headers.authorization || "").match(/^Invite\s+(.+)$/i);
  return match?.[1] || null;
}

function vaultAuth(req, vaultId) {
  const raw = bearer(req); const deviceId = String(req.headers["x-granite-device"] || "");
  if (!raw || !validId(deviceId)) return null;
  const access = db.prepare("SELECT * FROM vault_tokens WHERE token_hash=? AND vault_id=? AND revoked_at IS NULL").get(hash(raw), vaultId);
  const device = db.prepare("SELECT * FROM devices WHERE vault_id=? AND id=? AND revoked_at IS NULL").get(vaultId, deviceId);
  if (!access || !device) return null;
  db.prepare("UPDATE vault_tokens SET last_used_at=? WHERE id=?").run(now(), access.id);
  db.prepare("UPDATE devices SET last_seen_at=? WHERE vault_id=? AND id=?").run(now(), vaultId, deviceId);
  return { access, device };
}

function adminStatic(pathname, res) {
  const files = {
    "/admin": ["index.html", "text/html; charset=utf-8"],
    "/admin/": ["index.html", "text/html; charset=utf-8"],
    "/admin/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/admin/styles.css": ["styles.css", "text/css; charset=utf-8"],
  };
  const entry = files[pathname];
  if (!entry) return false;
  const file = join(root, "server-admin", entry[0]);
  securityHeaders(res); res.statusCode = 200; res.setHeader("Content-Type", entry[1]);
  res.end(readFileSync(file)); return true;
}

function serverStats() {
  const vaults = db.prepare("SELECT COUNT(*) count, COALESCE(SUM(used_bytes),0) bytes FROM vaults WHERE disabled_at IS NULL").get();
  return {
    version: VERSION,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    vaults: vaults.count,
    storedBytes: vaults.bytes,
    revisions: db.prepare("SELECT COUNT(*) count FROM revisions").get().count,
    blobs: db.prepare("SELECT COUNT(*) count FROM blob_commits").get().count,
    devices: db.prepare("SELECT COUNT(*) count FROM devices WHERE revoked_at IS NULL").get().count,
    registrationOpen: config.registrationOpen,
    maintenanceMode: config.maintenanceMode,
    publicUrl: config.publicUrl,
  };
}

async function createBackup(req) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destination = join(backupsDir, stamp); mkdirSync(destination, { recursive: true, mode: 0o700 });
  await sqliteBackup(db, join(destination, "granite.db"));
  if (existsSync(blobsDir)) cpSync(blobsDir, join(destination, "blobs"), { recursive: true });
  const manifest = { format: "granite-server-backup", version: 1, createdAt: new Date().toISOString(), stats: serverStats() };
  writeFileSync(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  audit("admin", "backup.create", stamp, "success", req, manifest.stats);
  return { id: stamp, createdAt: manifest.createdAt };
}

async function handleAdmin(req, res, url) {
  if (req.method === "POST" && url.pathname === "/admin/api/login") {
    const ip = req.socket.remoteAddress || "unknown"; const recent = (loginAttempts.get(ip) || []).filter((time) => now() - time < 10 * 60_000);
    if (recent.length >= 8) return error(res, 429, "rate_limited", "Too many login attempts");
    const body = await readBody(req, 16_384); const supplied = String(body.token || "");
    const row = supplied ? db.prepare("SELECT * FROM admin_tokens WHERE token_hash=? AND revoked_at IS NULL").get(hash(supplied)) : null;
    if (!row || !safeEqual(row.token_hash, hash(supplied))) {
      recent.push(now()); loginAttempts.set(ip, recent); audit("anonymous", "admin.login", null, "denied", req); return error(res, 401, "invalid_credentials", "Invalid administrator token");
    }
    loginAttempts.delete(ip);
    const sessionRaw = `gr_session_${token()}`; const csrf = token(); const id = token(16); const expires = now() + config.sessionHours * 3_600_000;
    db.prepare("INSERT INTO admin_sessions(id,token_hash,csrf_hash,created_at,expires_at,last_seen_at,remote_address) VALUES(?,?,?,?,?,?,?)")
      .run(id, hash(sessionRaw), hash(csrf), now(), expires, now(), ip);
    db.prepare("UPDATE admin_tokens SET last_used_at=? WHERE id=?").run(now(), row.id);
    const secure = String(config.publicUrl).startsWith("https:") ? "; Secure" : "";
    res.setHeader("Set-Cookie", `granite_admin=${encodeURIComponent(sessionRaw)}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${config.sessionHours * 3600}${secure}`);
    audit(`admin:${row.id}`, "admin.login", null, "success", req); return sendJSON(res, 200, { csrf, expiresAt: expires });
  }
  const mutation = !["GET", "HEAD"].includes(req.method);
  const session = adminSession(req, mutation);
  if (!session) return error(res, 401, "admin_auth_required", "Administrator authentication required");
  if (req.method === "GET" && url.pathname === "/admin/api/session") return sendJSON(res, 200, { csrf: null, authenticated: true, expiresAt: session.expires_at });
  if (req.method === "POST" && url.pathname === "/admin/api/logout") {
    db.prepare("DELETE FROM admin_sessions WHERE id=?").run(session.id);
    res.setHeader("Set-Cookie", "granite_admin=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0");
    return sendJSON(res, 200, { ok: true });
  }
  if (req.method === "GET" && url.pathname === "/admin/api/status") return sendJSON(res, 200, serverStats());
  if (req.method === "GET" && url.pathname === "/admin/api/vaults") {
    const rows = db.prepare(`SELECT v.*, (SELECT COUNT(*) FROM devices d WHERE d.vault_id=v.id AND d.revoked_at IS NULL) devices,
      (SELECT COUNT(*) FROM revisions r WHERE r.vault_id=v.id) revisions,
      (SELECT COUNT(*) FROM blob_commits b WHERE b.vault_id=v.id) blobs FROM vaults v ORDER BY created_at DESC`).all();
    return sendJSON(res, 200, { vaults: rows });
  }
  if (req.method === "GET" && url.pathname === "/admin/api/devices") {
    return sendJSON(res, 200, { devices: db.prepare("SELECT id,vault_id,created_at,last_seen_at,revoked_at FROM devices ORDER BY created_at DESC").all() });
  }
  if (req.method === "GET" && url.pathname === "/admin/api/audit") {
    return sendJSON(res, 200, { events: db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT 100").all().map((row) => ({ ...row, details: parseJSON(row.details) })) });
  }
  if (req.method === "POST" && url.pathname === "/admin/api/invites") {
    const body = await readBody(req, 16_384); const raw = `gr_invite_${token()}`; const id = token(16); const expiresAt = now() + Math.min(168, Math.max(1, Number(body.hours) || 24)) * 3_600_000;
    db.prepare("INSERT INTO invites(id,token_hash,label,created_at,expires_at) VALUES(?,?,?,?,?)").run(id, hash(raw), String(body.label || "Vault invitation").slice(0, 80), now(), expiresAt);
    audit("admin", "invite.create", id, "success", req); return sendJSON(res, 201, { id, token: raw, expiresAt });
  }
  const deviceInviteMatch = url.pathname.match(/^\/admin\/api\/vaults\/([^/]+)\/device-invites$/);
  if (req.method === "POST" && deviceInviteMatch && validId(deviceInviteMatch[1])) {
    const vaultId = deviceInviteMatch[1];
    if (!db.prepare("SELECT 1 ok FROM vaults WHERE id=? AND disabled_at IS NULL").get(vaultId)) return error(res, 404, "vault_not_found", "Vault not found");
    const body = await readBody(req, 16_384); const raw = `gr_device_${token()}`; const id = token(16); const expiresAt = now() + Math.min(168, Math.max(1, Number(body.hours) || 1)) * 3_600_000;
    db.prepare("INSERT INTO device_invites(id,vault_id,token_hash,label,created_at,expires_at) VALUES(?,?,?,?,?,?)").run(id, vaultId, hash(raw), String(body.label || "New device").slice(0, 80), now(), expiresAt);
    audit("admin", "device_invite.create", `${vaultId}:${id}`, "success", req); return sendJSON(res, 201, { id, vaultId, token: raw, expiresAt });
  }
  if (req.method === "PUT" && url.pathname === "/admin/api/settings") {
    const body = await readBody(req, 16_384);
    if (typeof body.registrationOpen === "boolean") config.registrationOpen = body.registrationOpen;
    if (typeof body.maintenanceMode === "boolean") config.maintenanceMode = body.maintenanceMode;
    saveConfig(config); audit("admin", "settings.update", null, "success", req, { registrationOpen: config.registrationOpen, maintenanceMode: config.maintenanceMode });
    return sendJSON(res, 200, serverStats());
  }
  if (req.method === "POST" && url.pathname === "/admin/api/backup") return sendJSON(res, 201, await createBackup(req));
  const deviceMatch = url.pathname.match(/^\/admin\/api\/devices\/([^/]+)\/revoke$/);
  if (req.method === "POST" && deviceMatch && validId(deviceMatch[1])) {
    db.prepare("UPDATE devices SET revoked_at=? WHERE id=?").run(now(), deviceMatch[1]); audit("admin", "device.revoke", deviceMatch[1], "success", req); return sendJSON(res, 200, { ok: true });
  }
  return error(res, 404, "not_found", "Admin endpoint not found");
}

function envelopeSize(envelope) { return Buffer.byteLength(jsonText(envelope || {})); }

async function handleSync(req, res, url) {
  if (req.method === "POST" && url.pathname === "/v1/vaults") {
    if (!config.registrationOpen) return error(res, 403, "registration_closed", "Vault registration is closed");
    const inviteRaw = inviteBearer(req); const invite = inviteRaw ? db.prepare("SELECT * FROM invites WHERE token_hash=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?").get(hash(inviteRaw), now()) : null;
    if (!invite) return error(res, 401, "invalid_invite", "A valid one-use invitation is required");
    const body = await readBody(req, config.maxRevisionBytes); const { vaultId, deviceId, publicKey, keyEnvelope } = body;
    if (!validId(vaultId) || !validId(deviceId) || !keyEnvelope || envelopeSize(keyEnvelope) > config.maxRevisionBytes) return error(res, 400, "invalid_vault", "Invalid vault registration payload");
    const accessRaw = `gr_vault_${token()}`;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO vaults(id,created_at,quota_bytes) VALUES(?,?,?)").run(vaultId, now(), config.defaultQuotaBytes);
      db.prepare("INSERT INTO devices(id,vault_id,public_key,created_at,last_seen_at) VALUES(?,?,?,?,?)").run(deviceId, vaultId, String(publicKey || "").slice(0, 4096), now(), now());
      db.prepare("INSERT INTO vault_tokens(id,vault_id,token_hash,label,created_at) VALUES(?,?,?,?,?)").run(token(16), vaultId, hash(accessRaw), "Initial device", now());
      db.prepare("INSERT INTO key_envelopes(vault_id,envelope_id,envelope_type,payload,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(vaultId, "recovery", "recovery", jsonText(keyEnvelope), now(), now());
      db.prepare("UPDATE invites SET used_at=? WHERE id=?").run(now(), invite.id); db.exec("COMMIT");
    } catch (err) { db.exec("ROLLBACK"); throw err; }
    audit(`device:${deviceId}`, "vault.create", vaultId, "success", req); return sendJSON(res, 201, { vaultId, accessToken: accessRaw, protocolVersion: 1 });
  }
  const match = url.pathname.match(/^\/v1\/vaults\/([^/]+)(\/.*)?$/);
  if (!match || !validId(match[1])) return error(res, 404, "not_found", "Sync endpoint not found");
  const vaultId = match[1]; const suffix = match[2] || "";
  if (req.method === "POST" && suffix === "/devices") {
    if (config.maintenanceMode) return error(res, 503, "maintenance", "Server is in maintenance mode");
    const inviteRaw = inviteBearer(req); const invite = inviteRaw ? db.prepare("SELECT * FROM device_invites WHERE vault_id=? AND token_hash=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?").get(vaultId, hash(inviteRaw), now()) : null;
    if (!invite) return error(res, 401, "invalid_device_invite", "A valid one-use device invitation is required");
    const body = await readBody(req, 32_768); if (!validId(body.deviceId)) return error(res, 400, "invalid_device", "Invalid device registration payload");
    const accessRaw = `gr_vault_${token()}`;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO devices(id,vault_id,public_key,created_at,last_seen_at) VALUES(?,?,?,?,?)").run(body.deviceId, vaultId, String(body.publicKey || "").slice(0, 4096), now(), now());
      db.prepare("INSERT INTO vault_tokens(id,vault_id,token_hash,label,created_at) VALUES(?,?,?,?,?)").run(token(16), vaultId, hash(accessRaw), "Enrolled device", now());
      db.prepare("UPDATE device_invites SET used_at=? WHERE id=?").run(now(), invite.id); db.exec("COMMIT");
    } catch (err) { db.exec("ROLLBACK"); throw err; }
    const envelopes = db.prepare("SELECT envelope_id AS id,envelope_type AS type,payload FROM key_envelopes WHERE vault_id=?").all(vaultId).map((row) => ({ ...row, payload: parseJSON(row.payload) }));
    audit(`device:${body.deviceId}`, "device.enrol", vaultId, "success", req); return sendJSON(res, 201, { vaultId, deviceId: body.deviceId, accessToken: accessRaw, envelopes, protocolVersion: 1 });
  }
  const auth = vaultAuth(req, vaultId);
  if (!auth) return error(res, 401, "vault_auth_required", "Valid vault and device credentials are required");
  if (config.maintenanceMode && !["GET", "HEAD"].includes(req.method)) return error(res, 503, "maintenance", "Server is in maintenance mode");

  if (req.method === "GET" && suffix === "/key-envelopes") {
    return sendJSON(res, 200, { envelopes: db.prepare("SELECT envelope_id AS id,envelope_type AS type,payload,created_at,updated_at FROM key_envelopes WHERE vault_id=?").all(vaultId).map((row) => ({ ...row, payload: parseJSON(row.payload) })) });
  }
  if (req.method === "PUT" && suffix === "/key-envelopes") {
    const body = await readBody(req, config.maxRevisionBytes);
    if (!validId(body.id) || !["passphrase", "recovery", "device"].includes(body.type) || envelopeSize(body.payload) > config.maxRevisionBytes) return error(res, 400, "invalid_envelope", "Invalid key envelope");
    db.prepare(`INSERT INTO key_envelopes(vault_id,envelope_id,envelope_type,payload,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(vault_id,envelope_id) DO UPDATE SET envelope_type=excluded.envelope_type,payload=excluded.payload,updated_at=excluded.updated_at`)
      .run(vaultId, body.id, body.type, jsonText(body.payload), now(), now());
    audit(`device:${auth.device.id}`, "key_envelope.put", `${vaultId}:${body.id}`, "success", req); return sendJSON(res, 200, { ok: true });
  }
  if (req.method === "GET" && suffix === "/changes") {
    const cursor = Math.max(0, Number(url.searchParams.get("cursor")) || 0); const limit = Math.min(250, Math.max(1, Number(url.searchParams.get("limit")) || 100));
    const rows = db.prepare(`SELECT c.sequence,c.object_id,c.revision_id,r.parents,r.envelope,r.created_at FROM change_log c
      JOIN revisions r ON r.vault_id=c.vault_id AND r.revision_id=c.revision_id WHERE c.vault_id=? AND c.sequence>? ORDER BY c.sequence LIMIT ?`).all(vaultId, cursor, limit);
    const changes = rows.map((row) => ({ sequence: row.sequence, objectId: row.object_id, revisionId: row.revision_id, parents: parseJSON(row.parents, []), envelope: parseJSON(row.envelope), createdAt: row.created_at }));
    return sendJSON(res, 200, { changes, cursor: changes.at(-1)?.sequence || cursor, hasMore: changes.length === limit });
  }
  if (req.method === "POST" && suffix === "/revisions:batch") {
    const body = await readBody(req, config.maxRevisionBytes * 4); const revisions = Array.isArray(body.revisions) ? body.revisions : [];
    if (!revisions.length || revisions.length > 50) return error(res, 400, "invalid_batch", "Revision batch must contain 1–50 items");
    const accepted = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const revision of revisions) {
        const parents = Array.isArray(revision.parents) ? revision.parents : [];
        const bytes = envelopeSize(revision.envelope);
        if (!validId(revision.objectId) || !validId(revision.revisionId) || parents.length > 8 || !parents.every(validId) || bytes > config.maxRevisionBytes) throw Object.assign(new Error("Invalid revision envelope"), { status: 400 });
        const exists = db.prepare("SELECT 1 ok FROM revisions WHERE vault_id=? AND revision_id=?").get(vaultId, revision.revisionId);
        if (exists) { accepted.push(revision.revisionId); continue; }
        for (const parent of parents) if (!db.prepare("SELECT 1 ok FROM revisions WHERE vault_id=? AND object_id=? AND revision_id=?").get(vaultId, revision.objectId, parent)) throw Object.assign(new Error("Revision parent is missing"), { status: 409 });
        db.prepare("INSERT INTO revisions(vault_id,object_id,revision_id,parents,envelope,ciphertext_bytes,created_at) VALUES(?,?,?,?,?,?,?)")
          .run(vaultId, revision.objectId, revision.revisionId, jsonText(parents), jsonText(revision.envelope), bytes, now());
        parents.forEach((parent) => db.prepare("DELETE FROM object_heads WHERE vault_id=? AND object_id=? AND revision_id=?").run(vaultId, revision.objectId, parent));
        db.prepare("INSERT OR IGNORE INTO object_heads(vault_id,object_id,revision_id) VALUES(?,?,?)").run(vaultId, revision.objectId, revision.revisionId);
        db.prepare("INSERT INTO change_log(vault_id,object_id,revision_id,created_at) VALUES(?,?,?,?)").run(vaultId, revision.objectId, revision.revisionId, now());
        db.prepare("UPDATE vaults SET used_bytes=used_bytes+? WHERE id=?").run(bytes, vaultId); accepted.push(revision.revisionId);
      }
      const usage = db.prepare("SELECT used_bytes,quota_bytes FROM vaults WHERE id=?").get(vaultId);
      if (usage.used_bytes > usage.quota_bytes) throw Object.assign(new Error("Vault quota exceeded"), { status: 413 });
      db.exec("COMMIT");
    } catch (err) { db.exec("ROLLBACK"); throw err; }
    return sendJSON(res, 201, { accepted });
  }
  const chunkMatch = suffix.match(/^\/blobs\/([^/]+)\/chunks\/(\d+)$/);
  if (chunkMatch && validId(chunkMatch[1])) {
    const blobId = chunkMatch[1]; const index = Number(chunkMatch[2]); if (!Number.isSafeInteger(index) || index < 0 || index > 1_000_000) return error(res, 400, "invalid_chunk", "Invalid chunk index");
    const record = db.prepare("SELECT * FROM blob_chunks WHERE vault_id=? AND blob_id=? AND chunk_index=?").get(vaultId, blobId, index);
    if (req.method === "HEAD") { res.statusCode = record ? 200 : 404; if (record) { res.setHeader("ETag", record.etag); res.setHeader("Content-Length", record.size); } return res.end(); }
    if (req.method === "GET") {
      if (!record || !existsSync(record.storage_key)) return error(res, 404, "chunk_not_found", "Chunk not found");
      securityHeaders(res); res.statusCode = 200; res.setHeader("Content-Type", "application/octet-stream"); res.setHeader("Content-Length", record.size); res.setHeader("ETag", record.etag); return createReadStream(record.storage_key).pipe(res);
    }
    if (req.method === "PUT") {
      const content = await readBody(req, config.maxChunkBytes, true); if (!content.length) return error(res, 400, "empty_chunk", "Chunk cannot be empty");
      const etag = hash(content); const dir = join(blobsDir, vaultId, blobId); mkdirSync(dir, { recursive: true, mode: 0o700 }); const path = join(dir, `${index}.bin`);
      if (record && record.etag !== etag) return error(res, 409, "chunk_conflict", "Chunk index already contains different ciphertext");
      if (!record) {
        const vault = db.prepare("SELECT used_bytes,quota_bytes FROM vaults WHERE id=?").get(vaultId); if (vault.used_bytes + content.length > vault.quota_bytes) return error(res, 413, "quota_exceeded", "Vault quota exceeded");
        writeFileSync(path, content, { mode: 0o600 });
        db.prepare("INSERT INTO blob_chunks(vault_id,blob_id,chunk_index,size,storage_key,etag,created_at) VALUES(?,?,?,?,?,?,?)").run(vaultId, blobId, index, content.length, path, etag, now());
        db.prepare("UPDATE vaults SET used_bytes=used_bytes+? WHERE id=?").run(content.length, vaultId);
      }
      return sendJSON(res, record ? 200 : 201, { etag, size: content.length });
    }
  }
  const completeMatch = suffix.match(/^\/blobs\/([^/]+):complete$/);
  if (req.method === "POST" && completeMatch && validId(completeMatch[1])) {
    const blobId = completeMatch[1]; const body = await readBody(req, config.maxRevisionBytes); const count = Number(body.chunkCount);
    if (!Number.isSafeInteger(count) || count < 1 || count > 1_000_000 || typeof body.header !== "string" || !body.manifest) return error(res, 400, "invalid_blob_commit", "Invalid blob commit");
    const chunks = db.prepare("SELECT chunk_index,size FROM blob_chunks WHERE vault_id=? AND blob_id=? ORDER BY chunk_index").all(vaultId, blobId);
    if (chunks.length !== count || chunks.some((chunk, index) => chunk.chunk_index !== index)) return error(res, 409, "chunks_incomplete", "Not all contiguous chunks are uploaded");
    const total = chunks.reduce((sum, chunk) => sum + chunk.size, 0);
    db.prepare(`INSERT INTO blob_commits(vault_id,blob_id,chunk_count,total_bytes,header,manifest,committed_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(vault_id,blob_id) DO UPDATE SET chunk_count=excluded.chunk_count,total_bytes=excluded.total_bytes,header=excluded.header,manifest=excluded.manifest,committed_at=excluded.committed_at`)
      .run(vaultId, blobId, count, total, body.header.slice(0, 4096), jsonText(body.manifest), now());
    return sendJSON(res, 201, { blobId, chunkCount: count, totalBytes: total });
  }
  const manifestMatch = suffix.match(/^\/blobs\/([^/]+)$/);
  if (req.method === "GET" && manifestMatch && validId(manifestMatch[1])) {
    const row = db.prepare("SELECT blob_id,chunk_count,total_bytes,header,manifest,committed_at FROM blob_commits WHERE vault_id=? AND blob_id=?").get(vaultId, manifestMatch[1]);
    if (!row) return error(res, 404, "blob_not_found", "Committed blob not found");
    return sendJSON(res, 200, { blobId: row.blob_id, chunkCount: row.chunk_count, totalBytes: row.total_bytes, header: row.header, manifest: parseJSON(row.manifest), committedAt: row.committed_at });
  }
  return error(res, 404, "not_found", "Sync endpoint not found");
}

const server = createServer(async (req, res) => {
  applyCors(req, res);
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  const url = new URL(req.url, config.publicUrl);
  try {
    if (url.pathname === "/health") return sendJSON(res, 200, { status: "ok", version: VERSION, maintenance: config.maintenanceMode });
    if (url.pathname.startsWith("/admin/api/")) return await handleAdmin(req, res, url);
    if (adminStatic(url.pathname, res)) return;
    if (url.pathname.startsWith("/v1/")) return await handleSync(req, res, url);
    return error(res, 404, "not_found", "Route not found");
  } catch (err) {
    console.error(err);
    audit("server", "request.error", url.pathname, "error", req, { message: err.message });
    return error(res, err.status || 500, err.status ? "request_rejected" : "internal_error", err.status ? err.message : "Internal server error");
  }
});

server.requestTimeout = 120_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 1_000;
server.on("clientError", (error, socket) => {
  if (error.code !== "ECONNRESET" && socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  else socket.destroy();
});
server.on("error", (error) => {
  const detail = error.code === "EADDRINUSE" ? `${config.host}:${config.port} is already in use` : error.message;
  console.error(`Granite Sync could not start: ${detail}`);
  try { db.close(); } catch {}
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`Granite Sync ${VERSION} listening at ${config.publicUrl}`);
  console.log(`Dashboard: ${config.publicUrl.replace(/\/$/, "")}/admin`);
});

function shutdown(signal) {
  console.log(`Received ${signal}; closing Granite Sync`);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
