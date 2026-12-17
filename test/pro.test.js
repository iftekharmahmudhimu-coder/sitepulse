import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  generateLicenseKey, verifyLicense,
} from '../src/lib/license.js';
import { createStore } from '../src/lib/store.js';
import { computeSiteAnalytics } from '../src/lib/analytics.js';
import { buildHtmlReport } from '../src/lib/report.js';
import { dispatchAlerts, shouldSendDigest } from '../src/lib/alerts.js';
import { Monitor } from '../src/lib/monitor.js';
import { createApp } from '../src/server.js';

// Test keypair (the app verifies against whichever public key is configured).
const pair = crypto.generateKeyPairSync('ed25519');
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
process.env.SITEPULSE_LICENSE_PUBLIC_KEY_PEM = publicPem;

let lifetimeKey;

describe('license keys', () => {
  it('minted lifetime key verifies as Pro', () => {
    lifetimeKey = generateLicenseKey({ name: 'Test Owner', email: 't@example.com', plan: 'lifetime', privateKeyPem: privatePem });
    assert.match(lifetimeKey, /^SP1\./);
    const v = verifyLicense(lifetimeKey);
    assert.equal(v.valid, true);
    assert.equal(v.isPro, true);
    assert.equal(v.name, 'Test Owner');
    assert.equal(v.daysLeft, null);
  });

  it('yearly key carries an expiry ~365d out', () => {
    const key = generateLicenseKey({ name: 'Y', plan: 'yearly', privateKeyPem: privatePem });
    const v = verifyLicense(key);
    assert.equal(v.isPro, true);
    assert.ok(v.daysLeft >= 364 && v.daysLeft <= 365);
  });

  it('tampered and garbage keys are rejected', () => {
    const tampered = lifetimeKey.slice(0, -2) + (lifetimeKey.endsWith('aa') ? 'bb' : 'aa');
    assert.equal(verifyLicense(tampered).valid, false);
    assert.equal(verifyLicense('not-a-key').valid, false);
    assert.equal(verifyLicense('').valid, false);
  });

  it('expired keys are recognised as expired', () => {
    const key = generateLicenseKey({ name: 'Old', plan: 'yearly', expiresAt: '2020-01-01T00:00:00.000Z', privateKeyPem: privatePem });
    const v = verifyLicense(key);
    assert.equal(v.valid, false);
    assert.equal(v.expired, true);
  });
});

describe('store Pro gates', () => {
  let store;
  let firstId;

  before(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-pro-'));
    store = await createStore(path.join(dir, 'sites.json'));
    for (let i = 1; i <= 5; i++) {
      const s = await store.add({ url: `site${i}.example.org` });
      if (i === 1) firstId = s.id;
    }
  });

  it('free plan: 6th site is a PRO_LIMIT error', async () => {
    await assert.rejects(
      () => store.add({ url: 'site6.example.org' }),
      (err) => err.code === 'PRO_LIMIT',
    );
  });

  it('free plan: sub-hourly interval is a PRO_FEATURE error', async () => {
    await assert.rejects(
      () => store.update(firstId, { intervalMinutes: 5 }),
      (err) => err.code === 'PRO_FEATURE',
    );
    await assert.rejects(
      async () => store.requirePro('Email alerts'),
      (err) => err.code === 'PRO_FEATURE',
    );
  });

  it('after activation: unlimited sites, fast checks and long history', async () => {
    await store.updateSettings({ licenseKey: lifetimeKey });
    assert.equal(store.isPro(), true);

    const sixth = await store.add({ url: 'site6.example.org', intervalMinutes: 5 });
    assert.equal(sixth.intervalMinutes, 5);

    const result = { checkedAt: new Date().toISOString(), up: true, statusCode: 200, latencyMs: 10, ssl: null, domain: null };
    for (let i = 0; i < 105; i++) await store.recordCheck(firstId, result);
    assert.equal(store.get(firstId).history.length, 105); // > free cap of 100
  });
});

describe('analytics math', () => {
  it('computes uptime, latency and estimated downtime', () => {
    const now = new Date('2026-01-15T12:00:00Z');
    const history = [];
    for (let i = 0; i < 10; i++) {
      history.push({
        checkedAt: new Date(now.getTime() - (9 - i) * 3600_000).toISOString(),
        up: i !== 5,
        latencyMs: 100,
      });
    }
    const a = computeSiteAnalytics({ id: '1', name: 'S', url: 'https://s.example/', lastCheck: history[9], history }, { now });
    assert.equal(a.checks, 10);
    assert.equal(a.upChecks, 9);
    assert.equal(a.uptimePct, 90);
    assert.equal(a.avgLatencyMs, 100);
    assert.equal(a.p95LatencyMs, 100);
    assert.equal(a.estimatedDowntimeMinutes, 120); // gap into DOWN + gap back UP
  });

  it('empty history yields nulls, not NaN', () => {
    const a = computeSiteAnalytics({ id: '1', name: 'S', url: 'https://s.example/', lastCheck: null, history: [] });
    assert.equal(a.uptimePct, null);
    assert.equal(a.avgLatencyMs, null);
  });
});

describe('report generation', () => {
  it('escapes site names (no HTML injection) and includes key figures', () => {
    const html = buildHtmlReport([{
      id: '1', name: '<script>alert(1)</script>', url: 'https://x.example/',
      lastCheck: { up: true, latencyMs: 42, ssl: { daysLeft: 90 } },
      history: [{ checkedAt: new Date().toISOString(), up: true, latencyMs: 42 }],
    }]);
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /Overall uptime|uptime/i);
  });
});

describe('alert channels', () => {
  it('dispatches to Telegram with the configured token/chat (fetch stubbed)', async () => {
    const original = globalThis.fetch;
    let seenUrl; let seenBody;
    globalThis.fetch = async (url, opts) => {
      seenUrl = url; seenBody = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ ok: true }) };
    };
    try {
      const results = await dispatchAlerts(
        { alerts: { telegram: { enabled: true, botToken: 'TOK', chatId: '42' }, email: {}, digest: {} } },
        { subject: 's', text: 'hello down' },
      );
      assert.deepEqual(results, [{ channel: 'telegram', ok: true }]);
      assert.match(seenUrl, /api\.telegram\.org\/botTOK\/sendMessage/);
      assert.equal(seenBody.chat_id, '42');
      assert.match(seenBody.text, /hello down/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('digest timing: due after HH:MM, not twice a day, Pro only', () => {
    const digest = { enabled: true, time: '09:00', lastSentAt: null };
    assert.equal(shouldSendDigest({ digest, isPro: true }, new Date(2026, 0, 15, 10, 0)), true);
    assert.equal(shouldSendDigest({ digest, isPro: true }, new Date(2026, 0, 15, 8, 0)), false);
    assert.equal(shouldSendDigest({ digest, isPro: false }, new Date(2026, 0, 15, 10, 0)), false);
    const sent = { ...digest, lastSentAt: new Date(2026, 0, 15, 9, 5).toISOString() };
    assert.equal(shouldSendDigest({ digest: sent, isPro: true }, new Date(2026, 0, 15, 12, 0)), false);
  });
});

describe('Pro API', () => {
  let server; let base;
  let token;

  before(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-proapi-'));
    const store = await createStore(path.join(dir, 'sites.json'));
    const monitor = new Monitor(store);
    server = createApp({ store, monitor }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise((r) => server.close(r)));

  it('free plan: license status, 402 on analytics/status-page/fast sites', async () => {
    const lic = await (await fetch(`${base}/api/license`)).json();
    assert.equal(lic.isPro, false);
    assert.equal(lic.limits.maxSites, 5);

    const analytics = await fetch(`${base}/api/analytics`);
    assert.equal(analytics.status, 402);
    assert.equal((await analytics.json()).code, 'PRO_FEATURE');

    const page = await fetch(`${base}/api/status-page`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    });
    assert.equal(page.status, 402);

    const fast = await fetch(`${base}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:9', intervalMinutes: 5 }),
    });
    assert.equal(fast.status, 402);
  });

  it('invalid key activation is 400', async () => {
    const res = await fetch(`${base}/api/license/activate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'SP1.nope.nope' }),
    });
    assert.equal(res.status, 400);
  });

  it('valid activation unlocks analytics, report and status page', async () => {
    const res = await fetch(`${base}/api/license/activate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: lifetimeKey }),
    });
    const lic = await res.json();
    assert.equal(lic.isPro, true);
    assert.equal(lic.name, 'Test Owner');
    assert.equal(lic.keyPreview.includes(lifetimeKey), false); // never echoes full key

    const analytics = await (await fetch(`${base}/api/analytics?days=30`)).json();
    assert.equal(analytics.aggregate.sites, 0);

    const report = await fetch(`${base}/api/report`);
    assert.equal(report.status, 200);
    assert.match(await report.text(), /SitePulse/);

    const page = await (await fetch(`${base}/api/status-page`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    })).json();
    token = page.token;
    assert.ok(token);

    const pub = await fetch(`${base}/api/public/${token}`);
    assert.equal(pub.status, 200);
    assert.deepEqual((await pub.json()).sites, []);
    assert.equal((await fetch(`${base}/api/public/wrong-token`)).status, 404);
  });

  it('settings are masked and secrets survive blank saves', async () => {
    const saved = await fetch(`${base}/api/settings/alerts`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telegram: { enabled: true, botToken: 'SECRETTOK', chatId: '7' }, email: { enabled: false, pass: 'secretpass' } }),
    });
    assert.equal(saved.status, 200);
    const masked = await (await saved.json());
    assert.ok(!JSON.stringify(masked).includes('SECRETTOK'));
    assert.ok(!JSON.stringify(masked).includes('secretpass'));

    // Saving again without secrets keeps them server-side:
    const again = await (await fetch(`${base}/api/settings/alerts`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telegram: { enabled: true, chatId: '7' } }),
    })).json();
    assert.ok(again.alerts.telegram.botToken.includes('TOK'));
    assert.ok(again.alerts.telegram.botToken.includes('•'));
  });

  it('deactivation returns to free', async () => {
    const lic = await (await fetch(`${base}/api/license/deactivate`, { method: 'POST' })).json();
    assert.equal(lic.isPro, false);
  });
});
