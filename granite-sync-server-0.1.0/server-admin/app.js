const $ = (selector) => document.querySelector(selector);
const loginView = $("#login-view");
const dashboard = $("#dashboard");
let csrf = sessionStorage.getItem("granite-admin-csrf") || "";

function formatBytes(value) {
  const bytes = Number(value) || 0; if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"]; const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}
function formatTime(value) { return value ? new Date(Number(value)).toLocaleString() : "Never"; }
function formatDuration(seconds) { const days = Math.floor(seconds / 86400); const hours = Math.floor(seconds % 86400 / 3600); const minutes = Math.floor(seconds % 3600 / 60); return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`; }
function shortId(value) { return value?.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value; }
function escapeHTML(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
function toast(message) { const node = document.createElement("div"); node.className = "toast"; node.textContent = message; $("#toast-region").append(node); setTimeout(() => node.remove(), 2600); }

async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (options.body && !(options.body instanceof Blob)) headers["Content-Type"] = "application/json";
  if (!['GET', 'HEAD'].includes(options.method || 'GET') && csrf) headers["X-CSRF-Token"] = csrf;
  const response = await fetch(path, { ...options, headers, body: options.body && headers["Content-Type"] ? JSON.stringify(options.body) : options.body });
  const data = response.headers.get("content-type")?.includes("json") ? await response.json() : null;
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || `Request failed (${response.status})`), { status: response.status });
  return data;
}

async function loadDashboard() {
  const [status, vaultData, deviceData, auditData] = await Promise.all([
    api("/admin/api/status"), api("/admin/api/vaults"), api("/admin/api/devices"), api("/admin/api/audit"),
  ]);
  loginView.hidden = true; dashboard.hidden = false;
  $("#health-label").textContent = status.maintenanceMode ? "Maintenance mode" : `Online · v${status.version}`;
  $("#health-dot").className = status.maintenanceMode ? "warn" : "";
  $("#public-url").textContent = status.publicUrl;
  $("#metric-vaults").textContent = status.vaults;
  $("#metric-revisions").textContent = status.revisions.toLocaleString();
  $("#metric-blobs").textContent = status.blobs.toLocaleString();
  $("#metric-storage").textContent = formatBytes(status.storedBytes);
  $("#metric-devices").textContent = status.devices;
  $("#metric-uptime").textContent = formatDuration(status.uptimeSeconds);
  $("#registration-toggle").checked = status.registrationOpen;
  $("#maintenance-toggle").checked = status.maintenanceMode;
  renderVaults(vaultData.vaults); renderDevices(deviceData.devices); renderAudit(auditData.events);
}

function renderVaults(vaults) {
  $("#vault-count").textContent = `${vaults.length} total`; $("#vault-empty").hidden = vaults.length > 0;
  $("#vault-rows").innerHTML = vaults.map((vault) => `<tr><td title="${escapeHTML(vault.id)}">${escapeHTML(shortId(vault.id))}</td><td>${formatBytes(vault.used_bytes)} / ${formatBytes(vault.quota_bytes)}</td><td>${vault.devices}</td><td>${vault.revisions}</td><td>${vault.blobs}</td><td>${formatTime(vault.created_at)}</td><td><button class="quiet" data-invite-device="${escapeHTML(vault.id)}">Add device</button></td></tr>`).join("");
}
function renderDevices(devices) {
  $("#device-count").textContent = `${devices.filter((item) => !item.revoked_at).length} active`; $("#device-empty").hidden = devices.length > 0;
  $("#device-list").innerHTML = devices.map((device) => `<div class="device-row"><div><code title="${escapeHTML(device.id)}">${escapeHTML(shortId(device.id))}</code><small>Vault ${escapeHTML(shortId(device.vault_id))} · Last seen ${formatTime(device.last_seen_at)}</small></div><button data-revoke-device="${escapeHTML(device.id)}" ${device.revoked_at ? "disabled" : ""}>${device.revoked_at ? "Revoked" : "Revoke"}</button></div>`).join("");
}
function renderAudit(events) {
  $("#audit-list").innerHTML = events.length ? events.map((event) => `<div class="audit-row"><time>${formatTime(event.created_at)}</time><div><strong>${escapeHTML(event.action)}</strong><small>${escapeHTML(event.actor)}${event.target ? ` · ${escapeHTML(shortId(event.target))}` : ""}</small></div><span class="${escapeHTML(event.outcome)}">${escapeHTML(event.outcome)}</span></div>`).join("") : '<p class="empty">No server events yet.</p>';
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault(); $("#login-error").textContent = "";
  try {
    const result = await api("/admin/api/login", { method: "POST", body: { token: $("#admin-token").value } });
    csrf = result.csrf; sessionStorage.setItem("granite-admin-csrf", csrf); $("#admin-token").value = ""; await loadDashboard();
  } catch (error) { $("#login-error").textContent = error.message; }
});

$("#refresh-button").addEventListener("click", () => loadDashboard().then(() => toast("Dashboard refreshed")).catch((error) => toast(error.message)));
$("#logout-button").addEventListener("click", async () => { await api("/admin/api/logout", { method: "POST" }).catch(() => {}); sessionStorage.removeItem("granite-admin-csrf"); csrf = ""; dashboard.hidden = true; loginView.hidden = false; });

async function updateSettings() {
  try { await api("/admin/api/settings", { method: "PUT", body: { registrationOpen: $("#registration-toggle").checked, maintenanceMode: $("#maintenance-toggle").checked } }); await loadDashboard(); toast("Server settings updated"); }
  catch (error) { toast(error.message); await loadDashboard(); }
}
$("#registration-toggle").addEventListener("change", updateSettings);
$("#maintenance-toggle").addEventListener("change", updateSettings);

$("#invite-button").addEventListener("click", async () => {
  try {
    const result = await api("/admin/api/invites", { method: "POST", body: { label: $("#invite-label").value, hours: Number($("#invite-hours").value) } });
    $("#invite-result").hidden = false; $("#invite-token").textContent = result.token; toast("One-use invitation created");
  } catch (error) { toast(error.message); }
});
$("#copy-invite").addEventListener("click", async () => { await navigator.clipboard.writeText($("#invite-token").textContent); toast("Invitation copied"); });
$("#backup-button").addEventListener("click", async () => {
  $("#backup-button").disabled = true; $("#backup-status").textContent = "Creating consistent backup…";
  try { const result = await api("/admin/api/backup", { method: "POST" }); $("#backup-status").textContent = `Backup ${result.id} created`; await loadDashboard(); }
  catch (error) { $("#backup-status").textContent = error.message; }
  finally { $("#backup-button").disabled = false; }
});

document.addEventListener("click", async (event) => {
  const inviteDevice = event.target.closest("[data-invite-device]");
  if (inviteDevice) {
    try {
      const result = await api(`/admin/api/vaults/${encodeURIComponent(inviteDevice.dataset.inviteDevice)}/device-invites`, { method: "POST", body: { label: "New Granite device", hours: 1 } });
      $("#invite-result").hidden = false; $("#invite-token").textContent = result.token; toast("One-use device invitation created");
    } catch (error) { toast(error.message); }
    return;
  }
  const button = event.target.closest("[data-revoke-device]"); if (!button || button.disabled) return;
  if (!confirm("Revoke this device? It will lose future server access, but existing local plaintext cannot be erased remotely.")) return;
  try { await api(`/admin/api/devices/${encodeURIComponent(button.dataset.revokeDevice)}/revoke`, { method: "POST" }); await loadDashboard(); toast("Device revoked"); }
  catch (error) { toast(error.message); }
});

async function resume() {
  if (!csrf) return;
  try { await api("/admin/api/session"); await loadDashboard(); } catch { sessionStorage.removeItem("granite-admin-csrf"); csrf = ""; }
}
resume();
