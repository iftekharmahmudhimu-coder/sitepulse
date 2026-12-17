import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore, defaultDataFile, summarize } from './lib/store.js';
import { Monitor } from './lib/monitor.js';
import { normalizeUrl } from './lib/normalize.js';
import { sitesToCsv, parseImportText } from './lib/exporter.js';
import { FREE_LIMITS, PRO_LIMITS, verifyLicense, keyPreview } from './lib/license.js';
import { computeSiteAnalytics, computeAggregateAnalytics } from './lib/analytics.js';
import { buildHtmlReport } from './lib/report.js';
import { dispatchAlerts } from './lib/alerts.js';
import crypto from 'node:crypto';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const startedAt = Date.now();

export const DEMO_SITES = [
  { url: 'https://example.com', name: 'Example', demo: true },
  { url: 'https://www.google.com', name: 'Google', demo: true },
  { url: 'https://github.com', name: 'GitHub', demo: true },
];

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createApp({ store, monitor }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(publicDir));

  app.get('/api/health', (req, res) => {
    const sites = store.list();
    res.json({
      ok: true,
      service: 'sitepulse',
      version: '1.0.0',
      sites: sites.length,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/api/sites', (req, res) => {
    let sites = store.list().map(summarize);
    const { search = '', status = 'all', sort = 'expiry' } = req.query;
    if (search) {
      const q = String(search).toLowerCase();
      sites = sites.filter((s) => s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q));
    }
    if (status === 'up') sites = sites.filter((s) => s.computed.up === true);
    else if (status === 'down') sites = sites.filter((s) => s.computed.up === false);
    else if (status === 'expiring') sites = sites.filter((s) => s.computed.expiringSoon || s.computed.expired);
    else if (status === 'disabled') sites = sites.filter((s) => !s.enabled);

    const by = {
      expiry: (a, b) => (a.computed.sslDays ?? Infinity) - (b.computed.sslDays ?? Infinity),
      name: (a, b) => a.name.localeCompare(b.name),
      latency: (a, b) => (a.lastCheck?.latencyMs ?? Infinity) - (b.lastCheck?.latencyMs ?? Infinity),
      newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
    };
    sites.sort(by[sort] || by.expiry);
    res.json(sites);
  });

  app.post('/api/sites', asyncRoute(async (req, res) => {
    const site = await store.add(req.body || {});
    monitor.start(site);
    // First check runs immediately so the dashboard shows a result straight away.
    const checked = await monitor.checkAndRecord(site, { notify: false });
    res.status(201).json(summarize(checked || site));
  }));

  app.get('/api/sites/:id', (req, res) => {
    const site = store.get(req.params.id);
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    res.json(summarize(site));
  });

  app.patch('/api/sites/:id', asyncRoute(async (req, res) => {
    const site = await store.update(req.params.id, req.body || {});
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    monitor.restart(site);
    res.json(summarize(site));
  }));

  app.delete('/api/sites/:id', asyncRoute(async (req, res) => {
    const removed = await store.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'Site not found.' });
    monitor.stop(removed.id);
    res.json({ ok: true, removed: removed.id });
  }));

  app.post('/api/sites/:id/check', asyncRoute(async (req, res) => {
    const site = store.get(req.params.id);
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    const checked = await monitor.checkAndRecord(site);
    res.json(summarize(checked));
  }));

  app.post('/api/check-all', asyncRoute(async (req, res) => {
    const results = await monitor.checkAll();
    res.json(results.map(summarize));
  }));

  app.get('/api/sites/:id/history', (req, res) => {
    const site = store.get(req.params.id);
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    res.json(site.history || []);
  });

  app.post('/api/import', asyncRoute(async (req, res) => {
    const { text = '', urls = [], intervalMinutes, alertDays } = req.body || {};
    const candidates = [...urls, ...parseImportText(text)];
    const added = [];
    const skipped = [];
    for (const url of candidates) {
      try {
        const n = normalizeUrl(String(url));
        if (store.get(n.url)) { skipped.push({ url: String(url), reason: 'already monitored' }); continue; }
        const site = await store.add({ url: n.url, intervalMinutes, alertDays });
        monitor.start(site);
        added.push(site);
      } catch (err) {
        skipped.push({ url: String(url), reason: err.message });
      }
    }
    // Check new sites concurrently — they are independent network calls.
    const checked = await Promise.all(added.map((s) => monitor.checkAndRecord(s, { notify: false })));
    res.status(201).json({ added: checked.map(summarize), skipped });
  }));

  app.get('/api/export', asyncRoute(async (req, res) => {
    const sites = store.list();
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sitepulse-sites.csv"');
      return res.send(sitesToCsv(sites));
    }
    res.setHeader('Content-Disposition', 'attachment; filename="sitepulse-sites.json"');
    res.json(sites);
  }));

  app.get('/api/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', at: new Date().toISOString(), message: 'Live updates connected' })}\n\n`);
    const onEvent = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    monitor.on('event', onEvent);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
    heartbeat.unref?.();
    req.on('close', () => {
      clearInterval(heartbeat);
      monitor.off('event', onEvent);
    });
  });

  app.get('/api/recent-events', (req, res) => res.json(monitor.events));

  /* -------- PRO: licensing, alert channels, analytics, reports -------- */

  const licensePayload = () => {
    const status = store.licenseStatus();
    const limits = status.isPro ? PRO_LIMITS : FREE_LIMITS;
    return {
      isPro: status.isPro,
      plan: status.isPro ? status.plan : 'free',
      name: status.name || null,
      email: status.email || null,
      expiresAt: status.expiresAt || null,
      daysLeft: status.daysLeft ?? null,
      reason: status.reason || null,
      keyPreview: keyPreview(store.getSettings().licenseKey),
      limits: {
        maxSites: limits.maxSites === Infinity ? null : limits.maxSites,
        minIntervalMinutes: limits.minIntervalMinutes,
        historyLimit: limits.historyLimit,
      },
      sitesUsed: store.list().length,
    };
  };

  const requirePro = (feature, res) => {
    try { store.requirePro(feature); return true; }
    catch (err) {
      res.status(402).json({ error: err.message, code: err.code, upgrade: true });
      return false;
    }
  };

  const maskedSettings = () => {
    const s = store.getSettings();
    delete s.licenseKey;
    if (s.alerts?.telegram?.botToken) {
      const t = s.alerts.telegram.botToken;
      s.alerts.telegram.botToken = `••••••••${t.slice(-4)}`;
    }
    if (s.alerts?.email?.pass) s.alerts.email.pass = '••••••••';
    return s;
  };

  app.get('/api/license', (req, res) => res.json(licensePayload()));

  app.post('/api/license/activate', asyncRoute(async (req, res) => {
    const key = String(req.body?.key || '').trim();
    const result = verifyLicense(key);
    if (!result.valid) {
      return res.status(400).json({
        error: result.reason || 'Invalid license key.',
        code: result.expired ? 'LICENSE_EXPIRED' : 'INVALID_LICENSE',
      });
    }
    await store.updateSettings({ licenseKey: key });
    monitor.startAll(); // faster intervals / longer history take effect now
    res.json(licensePayload());
  }));

  app.post('/api/license/deactivate', asyncRoute(async (req, res) => {
    await store.updateSettings({ licenseKey: null });
    monitor.startAll();
    res.json(licensePayload());
  }));

  app.get('/api/settings', (req, res) => res.json(maskedSettings()));

  app.patch('/api/settings/alerts', asyncRoute(async (req, res) => {
    const patch = JSON.parse(JSON.stringify(req.body?.alerts || req.body || {}));
    const enabling = patch.telegram?.enabled || patch.email?.enabled || patch.digest?.enabled;
    if (enabling && !requirePro('Email / Telegram alerts and daily digest', res)) return;
    // Blank secret fields mean "keep the saved one" (the UI only shows masks).
    if (patch.telegram && !patch.telegram.botToken) delete patch.telegram.botToken;
    if (patch.email && !patch.email.pass) delete patch.email.pass;
    await store.updateSettings({ alerts: patch });
    res.json(maskedSettings());
  }));

  app.post('/api/settings/test-alerts', asyncRoute(async (req, res) => {
    if (!requirePro('Email / Telegram alerts', res)) return;
    const results = await dispatchAlerts(store.getSettings(), {
      subject: '[SitePulse] Test alert',
      text: '✅ SitePulse test alert — your Pro alert channels are connected.',
    });
    if (!results.length) {
      return res.status(400).json({ error: 'No alert channel is enabled. Configure Telegram or Email first.', code: 'NO_CHANNEL' });
    }
    const allOk = results.every((r) => r.ok);
    res.status(allOk ? 200 : 502).json({ results, error: allOk ? undefined : results.filter((r) => !r.ok).map((r) => `${r.channel}: ${r.error}`).join(' · ') });
  }));

  app.post('/api/status-page', asyncRoute(async (req, res) => {
    if (!requirePro('Public status page', res)) return;
    const enabled = Boolean(req.body?.enabled);
    const current = store.getSettings().statusPage;
    const token = current.token || crypto.randomBytes(18).toString('hex');
    await store.updateSettings({ statusPage: { enabled, token } });
    res.json({ enabled, token: enabled ? token : null, url: enabled ? `/status.html?token=${token}` : null });
  }));

  app.get('/api/analytics', (req, res) => {
    if (!requirePro('Uptime analytics and reports', res)) return;
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const perSite = store.list().map((s) => computeSiteAnalytics(s, { windowDays: days }));
    res.json({ windowDays: days, generatedAt: new Date().toISOString(), aggregate: computeAggregateAnalytics(perSite), sites: perSite });
  });

  app.get('/api/report', (req, res) => {
    if (!requirePro('Uptime analytics and reports', res)) return;
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const html = buildHtmlReport(store.list(), { windowDays: days, license: store.licenseStatus() });
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sitepulse-report-${date}.html"`);
    res.send(html);
  });

  // Public, token-gated status page data. Deliberately exposes ONLY
  // name + up/down + latency + SSL days — no URLs, ids or settings.
  app.get('/api/public/:token', (req, res) => {
    const page = store.getSettings().statusPage;
    if (!page.enabled || !page.token || page.token !== req.params.token) {
      return res.status(404).json({ error: 'Status page not found.' });
    }
    res.json({
      generatedAt: new Date().toISOString(),
      sites: store.list().filter((s) => s.enabled).map((s) => ({
        name: s.name,
        up: s.lastCheck ? s.lastCheck.up : null,
        latencyMs: s.lastCheck?.latencyMs ?? null,
        sslDaysLeft: s.lastCheck?.ssl?.daysLeft ?? null,
        checkedAt: s.lastCheck?.checkedAt || null,
      })),
    });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route.' }));

  // SPA fallback for everything else (static files are served first).
  app.get('*', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));

  app.use((err, req, res, next) => {
    const status = err.code?.startsWith('PRO_') ? 402
      : err.code === 'DUPLICATE' ? 409
      : (/Invalid|required/i.test(err.message || '') ? 400 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({
      error: err.message || 'Internal server error',
      ...(err.code ? { code: err.code } : {}),
      ...(err.upgrade ? { upgrade: true } : {}),
    });
  });

  return app;
}

/**
 * Production entry used by both `npm start` and `sitepulse serve`.
 * Seeds 3 demo sites on a completely empty database so first-time
 * users see a working dashboard instantly (they can delete them).
 */
export async function startServer({ port, storeFile, seedDemoIfEmpty = true } = {}) {
  const store = await createStore(storeFile || defaultDataFile());
  const monitor = new Monitor(store);

  if (seedDemoIfEmpty && store.list().length === 0) {
    for (const demo of DEMO_SITES) {
      try { await store.add(demo); } catch { /* already exists */ }
    }
  }

  const app = createApp({ store, monitor });
  const listenPort = port ?? Number(process.env.PORT || 3000);
  const server = await new Promise((resolve) => {
    const s = app.listen(listenPort, () => resolve(s));
  });
  monitor.startAll();
  monitor.checkAll().catch(() => {});
  return { app, server, store, monitor, port: server.address().port };
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  startServer({ port }).then(async ({ server }) => {
    console.log(`SitePulse dashboard: http://localhost:${server.address().port}`);
  }).catch(async (err) => {
    console.error(err);
    await fs.writeFile('sitepulse-error.log', String(err?.stack || err)).catch(() => {});
    process.exit(1);
  });
}
