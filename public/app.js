const $ = (sel) => document.querySelector(sel);

/* AUTHOR: paste your Gumroad/Lemon Squeezy/Polar product URL here once
   your Pro product is live, e.g. 'https://yourname.gumroad.com/l/sitepulse-pro'.
   Until then the Upgrade buttons simply explain the plans. */
const UPGRADE_URL = 'https://cooldude271.gumroad.com/l/sitepulse-pro-lifetime';

let isPro = false;
let statusPageState = { enabled: false, token: null };
let sites = [];
let byId = new Map();
let editingId = null;
let reloadTimer = null;

// Dark mode (remembered on this device)
const savedTheme = localStorage.getItem('sitepulse-theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('#themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('sitepulse-theme', next);
});

/* ---------------- helpers ---------------- */
function relTime(iso) {
  if (!iso) return 'never checked';
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function fmtDate(iso) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}

function daysText(days) {
  if (days === null || days === undefined) return '';
  if (days < 0) return `${Math.abs(days)}d overdue!`;
  if (days === 0) return 'expires today!';
  if (days === 1) return 'expires tomorrow!';
  return `in ${days} days`;
}

const AVATAR_COLORS = ['#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#db2777', '#4f46e5'];
function avatarColor(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.code = data.code || null;
    err.upgrade = Boolean(data.upgrade);
    throw err;
  }
  return data;
}

/* ---------------- rendering ---------------- */
function drawSparkline(canvas, history) {
  const points = (history || []).filter((h) => h && typeof h.latencyMs === 'number');
  if (points.length < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 280;
  const h = 44;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const vals = points.map((p) => p.latencyMs);
  const max = Math.max(...vals, 50) * 1.15;
  const stepX = w / (points.length - 1);
  ctx.beginPath();
  points.forEach((p, i) => {
    const x = i * stepX;
    const y = h - 4 - (p.latencyMs / max) * (h - 10);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--primary') || '#2563eb';
  ctx.lineWidth = 2;
  ctx.stroke();
  points.forEach((p, i) => {
    const x = i * stepX;
    const y = h - 4 - (p.latencyMs / max) * (h - 10);
    ctx.beginPath();
    ctx.arc(x, y, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = p.up ? '#16a34a' : '#dc2626';
    ctx.fill();
  });
}

function sslBoxHTML(site) {
  const c = site.lastCheck;
  const state = site.computed?.sslState || 'unknown';
  if (!c?.ssl) {
    return site.protocol === 'http:'
      ? `<div class="ssl-box unknown">🔒 No SSL — this site uses plain HTTP</div>`
      : `<div class="ssl-box unknown">🔒 SSL certificate unknown (site unreachable or no HTTPS yet)</div>`;
  }
  const days = c.ssl.daysLeft;
  const label = state === 'expired' ? `🔴 SSL EXPIRED ${daysText(days)}`
    : state === 'critical' ? `🚨 SSL expires ${daysText(days)} — renew now!`
    : state === 'warning' ? `⚠️ SSL expires ${daysText(days)}`
    : `🛡️ SSL secure — expires ${daysText(days)}`;
  return `<div class="ssl-box ${state}">${label}<br><b>${fmtDate(c.ssl.validTo)}</b> · issued by ${esc(c.ssl.issuer || 'unknown')}${c.ssl.authorized ? '' : ' · ⚠️ certificate not trusted (self-signed?)'}</div>`;
}

function cardHTML(site) {
  const c = site.lastCheck;
  const up = site.computed?.up;
  const pill = up === null ? '<span class="pill unknown">Not checked</span>'
    : up ? '<span class="pill up">🟢 Online</span>' : '<span class="pill down">🔴 Offline</span>';
  const domain = c?.domain
    ? `<span>🌐 Domain expires <b>${fmtDate(c.domain.expiresAt)}</b> (${daysText(c.domain.daysLeft)})</span>` : '';
  return `
  <article class="site-card" data-id="${site.id}">
    <div class="site-head">
      <div class="avatar" style="background:${avatarColor(site.name)}">${esc(site.name.charAt(0).toUpperCase())}</div>
      <div>
        <h3>${esc(site.name)}${site.enabled ? '' : ' <small>(paused)</small>'}</h3>
        <a href="${esc(site.url)}" target="_blank" rel="noopener">${esc(site.url)}</a>
      </div>
      ${pill}
    </div>
    ${sslBoxHTML(site)}
    <div class="meta">
      <span>⚡ Response <b>${c ? `${c.latencyMs}ms` : '—'}</b></span>
      <span>HTTP <b>${c?.statusCode ?? '—'}</b></span>
      <span>🕐 Checked <b>${relTime(c?.checkedAt)}</b></span>
      ${domain}
    </div>
    ${c?.error ? `<div class="error-line">⚠️ ${esc(c.error)}</div>` : ''}
    <canvas class="spark" data-spark="${site.id}" aria-label="Response time history"></canvas>
    <div class="card-actions">
      <button class="btn btn-secondary btn-small" data-action="check" data-id="${site.id}">↻ Check now</button>
      <button class="btn btn-ghost btn-small" data-action="edit" data-id="${site.id}">✏️ Edit</button>
      <button class="btn btn-ghost btn-small btn-danger" data-action="delete" data-id="${site.id}">🗑 Remove</button>
    </div>
  </article>`;
}

function applyFilters(list) {
  const q = $('#searchInput').value.trim().toLowerCase();
  const status = $('#filterSelect').value;
  let out = list.filter((s) => !q || s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q));
  if (status === 'up') out = out.filter((s) => s.computed?.up === true);
  else if (status === 'down') out = out.filter((s) => s.computed?.up === false);
  else if (status === 'expiring') out = out.filter((s) => s.computed?.expiringSoon || s.computed?.expired);
  const sort = $('#sortSelect').value;
  const by = {
    expiry: (a, b) => (a.computed?.sslDays ?? Infinity) - (b.computed?.sslDays ?? Infinity),
    name: (a, b) => a.name.localeCompare(b.name),
    latency: (a, b) => (a.lastCheck?.latencyMs ?? Infinity) - (b.lastCheck?.latencyMs ?? Infinity),
    newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  };
  return out.sort(by[sort] || by.expiry);
}

function render() {
  $('#loadingMsg').hidden = true;
  const total = sites.length;
  const up = sites.filter((s) => s.computed?.up === true).length;
  const down = sites.filter((s) => s.computed?.up === false).length;
  const expiring = sites.filter((s) => s.computed?.expiringSoon || s.computed?.expired).length;
  const lats = sites.filter((s) => s.lastCheck?.latencyMs).map((s) => s.lastCheck.latencyMs);
  $('#statTotal').textContent = total;
  $('#statUp').textContent = up;
  $('#statDown').textContent = down;
  $('#statExpiring').textContent = expiring;
  $('#statAvg').textContent = lats.length ? `${Math.round(lats.reduce((a, b) => a + b, 0) / lats.length)}ms` : '—';

  $('#emptyState').hidden = total !== 0;
  const visible = applyFilters([...sites]);
  $('#siteGrid').innerHTML = visible.map(cardHTML).join('');
  for (const site of visible) {
    const canvas = document.querySelector(`canvas[data-spark="${site.id}"]`);
    if (canvas) drawSparkline(canvas, site.history);
  }
}

async function reload() {
  try {
    sites = await api('/api/sites?sort=expiry');
  } catch (err) {
    $('#loadingMsg').textContent = `Could not load websites: ${err.message}. Is the server running?`;
    return;
  }
  byId = new Map(sites.map((s) => [s.id, s]));
  render();
  loadProPanels().catch(() => {});
}

function scrollToPro() {
  $('#proSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function handleUpgradeError(err) {
  if (!err?.upgrade) return false;
  toast(`⭐ ${err.message}`);
  scrollToPro();
  return true;
}

/* ---------------- PRO panels ---------------- */
function updateLicenseUI(lic) {
  isPro = Boolean(lic?.isPro);
  const badge = $('#planBadge');
  badge.textContent = isPro ? `⭐ PRO (${lic.plan})` : 'Free plan';
  badge.className = isPro ? 'pill pro' : 'pill unknown';
  const limitText = lic?.limits?.maxSites ? ` (${lic.sitesUsed}/${lic.limits.maxSites} sites used)` : ' (unlimited sites)';
  $('#licenseInfo').innerHTML = isPro
    ? `Active for <b>${esc(lic.name || 'you')}</b> · ${lic.expiresAt ? `expires ${fmtDate(lic.expiresAt)} (${lic.daysLeft}d left)` : 'lifetime'}${limitText}`
    : `Free: up to 5 websites, hourly checks, dashboard alerts.${limitText}`;
  $('#deactivateBtn').hidden = !isPro;
  document.querySelectorAll('#featureList li').forEach((li) => {
    li.classList.toggle('unlocked', isPro);
    li.classList.toggle('locked', !isPro);
    const lock = li.querySelector('.lock');
    if (lock) lock.textContent = isPro ? '✅' : '🔒';
  });
}

function fillSettings(s) {
  if (!s?.alerts) return;
  const a = s.alerts;
  $('#tgEnabled').checked = Boolean(a.telegram?.enabled);
  $('#tgChat').value = a.telegram?.chatId || '';
  if (a.telegram?.botToken) $('#tgToken').placeholder = `Saved token ${a.telegram.botToken} — type to replace`;
  $('#emailEnabled').checked = Boolean(a.email?.enabled);
  $('#emHost').value = a.email?.host || '';
  $('#emPort').value = a.email?.port || 587;
  $('#emUser').value = a.email?.user || '';
  $('#emTo').value = a.email?.to || '';
  if (a.email?.pass) $('#emPass').placeholder = 'Saved password — type to replace';
  $('#digestEnabled').checked = Boolean(a.digest?.enabled);
  $('#digestTime').value = a.digest?.time || '09:00';

  statusPageState = s.statusPage || { enabled: false, token: null };
  const btn = $('#statusPageBtn');
  const link = $('#statusPageLink');
  btn.textContent = statusPageState.enabled ? '🌍 Turn OFF public status page' : '🌍 Turn on public status page';
  if (statusPageState.enabled && statusPageState.token) {
    const url = `${location.origin}/status.html?token=${statusPageState.token}`;
    link.innerHTML = `Your public status page: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`;
    link.hidden = false;
  } else {
    link.hidden = true;
  }
}

async function loadProPanels() {
  const [lic, settings] = await Promise.all([
    api('/api/license').catch(() => null),
    api('/api/settings').catch(() => null),
  ]);
  if (lic) updateLicenseUI(lic);
  if (settings) fillSettings(settings);

  const box = $('#analyticsBox');
  try {
    const data = await api('/api/analytics?days=30');
    const worst = [...data.sites].sort((x, y) => (x.uptimePct ?? 100) - (y.uptimePct ?? 100)).slice(0, 3);
    box.innerHTML = `📊 <b>Last 30 days:</b> ${data.aggregate.uptimePct ?? '—'}% overall uptime · ${data.aggregate.checks} checks · ~${data.aggregate.estimatedDowntimeMinutes} min downtime` +
      (worst.length ? `<br>${worst.map((s2) => `${esc(s2.name)}: ${s2.uptimePct ?? '—'}%`).join(' · ')}` : '');
  } catch (err) {
    box.textContent = err?.upgrade
      ? '📊 Uptime analytics unlock with PRO — per-site uptime %, latency percentiles and downtime estimates.'
      : '📊 Uptime analytics unlock with PRO.';
  }
}

$('#licenseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#licenseError');
  errEl.hidden = true;
  try {
    const lic = await api('/api/license/activate', {
      method: 'POST',
      body: JSON.stringify({ key: $('#licenseKeyInput').value }),
    });
    updateLicenseUI(lic);
    $('#licenseKeyInput').value = '';
    toast(`⭐ PRO activated${lic.name ? ` for ${lic.name}` : ''}! Unlimited sites and 1-minute checks unlocked.`);
    reload();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  }
});

$('#deactivateBtn').addEventListener('click', async () => {
  if (!confirm('Deactivate Pro on this device? You can reactivate anytime with your key.')) return;
  await api('/api/license/deactivate', { method: 'POST' });
  toast('Pro deactivated — back on the free plan.');
  reload();
});

document.querySelectorAll('.upgrade-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (UPGRADE_URL) { window.open(UPGRADE_URL, '_blank', 'noopener'); return; }
    toast('⭐ SitePulse PRO keys are sold by the author — the buy link will appear here soon. Already have a key? Paste it above!');
  });
});

$('#alertsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const patch = {
    telegram: { enabled: $('#tgEnabled').checked, chatId: $('#tgChat').value.trim() },
    email: {
      enabled: $('#emailEnabled').checked,
      host: $('#emHost').value.trim(),
      port: Number($('#emPort').value || 587),
      user: $('#emUser').value.trim(),
      to: $('#emTo').value.trim(),
    },
    digest: { enabled: $('#digestEnabled').checked, time: $('#digestTime').value || '09:00' },
  };
  const token = $('#tgToken').value.trim();
  if (token) patch.telegram.botToken = token;
  const pass = $('#emPass').value.trim();
  if (pass) patch.email.pass = pass;
  try {
    const saved = await api('/api/settings/alerts', { method: 'PATCH', body: JSON.stringify(patch) });
    fillSettings(saved);
    $('#tgToken').value = ''; $('#emPass').value = '';
    toast('✅ Alert settings saved.');
  } catch (err) {
    if (!handleUpgradeError(err)) toast(`⚠️ ${err.message}`);
  }
});

$('#testAlertsBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const res = await api('/api/settings/test-alerts', { method: 'POST' });
    toast(`✅ Test alert sent via ${res.results.map((r) => r.channel).join(', ')}.`);
  } catch (err) {
    if (!handleUpgradeError(err)) toast(`⚠️ ${err.message}`);
  } finally { btn.disabled = false; }
});

$('#reportBtn').addEventListener('click', (e) => {
  if (!isPro) {
    e.preventDefault();
    toast('⭐ Health reports are a PRO feature — activate a key above to download yours.');
  }
});

$('#statusPageBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const res = await api('/api/status-page', {
      method: 'POST',
      body: JSON.stringify({ enabled: !statusPageState.enabled }),
    });
    toast(res.enabled ? '🌍 Public status page is ON — copy the link below!' : 'Public status page turned off.');
    loadProPanels().catch(() => {});
  } catch (err) {
    if (!handleUpgradeError(err)) toast(`⚠️ ${err.message}`);
  } finally { btn.disabled = false; }
});

/* ---------------- add / bulk / sample ---------------- */
function showFormError(msg) {
  const el = $('#formError');
  el.textContent = msg || '';
  el.hidden = !msg;
}

$('#addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  showFormError('');
  const btn = $('#addBtn');
  btn.disabled = true; btn.textContent = 'Checking website…';
  try {
    const site = await api('/api/sites', {
      method: 'POST',
      body: JSON.stringify({
        url: $('#inputUrl').value,
        name: $('#inputName').value,
        intervalMinutes: Number($('#inputInterval').value),
        alertDays: Number($('#inputAlertDays').value),
        webhookUrl: $('#inputWebhook').value,
      }),
    });
    toast(site.lastCheck?.up
      ? `✅ ${site.name} is online (${site.lastCheck.latencyMs}ms). Now monitoring every ${site.intervalMinutes} min.`
      : `⚠️ ${site.name} added, but it looks offline right now — we'll keep checking.`);
    e.target.reset();
    $('#inputAlertDays').value = 30;
    await reload();
  } catch (err) {
    showFormError(err.message);
    handleUpgradeError(err);
  } finally {
    btn.disabled = false; btn.textContent = 'Start monitoring →';
  }
});

$('#bulkBtn').addEventListener('click', async () => {
  const text = $('#bulkText').value;
  const btn = $('#bulkBtn');
  btn.disabled = true;
  try {
    const res = await api('/api/import', { method: 'POST', body: JSON.stringify({ text }) });
    $('#bulkResult').textContent = `Added ${res.added.length}, skipped ${res.skipped.length}.`;
    toast(`✅ Added ${res.added.length} website(s).`);
    $('#bulkText').value = '';
    await reload();
  } catch (err) {
    $('#bulkResult').textContent = err.message;
  } finally { btn.disabled = false; }
});

$('#sampleBtn').addEventListener('click', async () => {
  await api('/api/import', {
    method: 'POST',
    body: JSON.stringify({ urls: ['https://example.com', 'https://www.google.com', 'https://github.com'] }),
  });
  toast('✨ Sample websites added — this is what monitoring looks like!');
  await reload();
});

/* ---------------- toolbar / actions ---------------- */
for (const id of ['#searchInput', '#filterSelect', '#sortSelect']) {
  $(id).addEventListener('input', render);
  $(id).addEventListener('change', render);
}

$('#checkAllBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = 'Checking all…';
  try {
    await api('/api/check-all', { method: 'POST' });
    toast('✅ All websites checked.');
  } catch (err) { toast(`⚠️ ${err.message}`); }
  finally { btn.disabled = false; btn.textContent = '↻ Check all now'; reload(); }
});

$('#siteGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  const site = byId.get(id);
  if (!site) return;

  if (action === 'delete') {
    if (!confirm(`Remove "${site.name}" from monitoring?`)) return;
    await api(`/api/sites/${id}`, { method: 'DELETE' });
    toast(`🗑 Removed ${site.name}.`);
    reload();
  } else if (action === 'check') {
    btn.disabled = true; btn.textContent = 'Checking…';
    try {
      const checked = await api(`/api/sites/${id}/check`, { method: 'POST' });
      toast(checked.lastCheck?.up ? `✅ ${site.name} is online (${checked.lastCheck.latencyMs}ms)` : `🔴 ${site.name} appears offline`);
    } catch (err) { toast(`⚠️ ${err.message}`); }
    reload();
  } else if (action === 'edit') {
    editingId = id;
    $('#editName').value = site.name;
    $('#editUrl').value = site.url;
    $('#editInterval').value = site.intervalMinutes;
    $('#editAlertDays').value = site.alertDays;
    $('#editEnabled').value = String(site.enabled !== false);
    $('#editError').hidden = true;
    $('#editDialog').showModal();
  }
});

$('#editCancel').addEventListener('click', (e) => { e.preventDefault(); $('#editDialog').close(); });
$('#editSave').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!editingId) return;
  try {
    await api(`/api/sites/${editingId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('#editName').value,
        url: $('#editUrl').value,
        intervalMinutes: Number($('#editInterval').value),
        alertDays: Number($('#editAlertDays').value),
        enabled: $('#editEnabled').value === 'true',
      }),
    });
    $('#editDialog').close();
    toast('✅ Website updated.');
    reload();
  } catch (err) {
    const el = $('#editError');
    el.textContent = err.message; el.hidden = false;
  }
});

/* ---------------- live updates (SSE) ---------------- */
try {
  const source = new EventSource('/api/events');
  source.onmessage = (e) => {
    try {
      const event = JSON.parse(e.data);
      if (event.type === 'connected') return;
      if (['down', 'ssl-expired', 'ssl-critical', 'ssl-warning', 'up'].includes(event.type)) {
        toast(`${event.type === 'up' ? '✅' : '🚨'} ${event.message}`);
      }
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(reload, 400);
    } catch { /* ignore malformed frames */ }
  };
} catch { /* SSE unavailable — manual refresh still works */ }

window.addEventListener('resize', () => render());
reload();
