import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkSite } from '../src/lib/checker.js';
import { createStore } from '../src/lib/store.js';
import { Monitor } from '../src/lib/monitor.js';
import { createApp } from '../src/server.js';

let webServer;
let base;
let apiServer;
let apiBase;
let store;

before(async () => {
  // A local "website under test" — no external network needed.
  webServer = http.createServer((req, res) => {
    if (req.url === '/broken') { res.writeHead(500); return res.end('boom'); }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('hello');
  });
  await new Promise((r) => webServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${webServer.address().port}`;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-api-'));
  store = await createStore(path.join(dir, 'sites.json'));
  const monitor = new Monitor(store);
  apiServer = createApp({ store, monitor }).listen(0, '127.0.0.1');
  await new Promise((r) => apiServer.once('listening', r));
  apiBase = `http://127.0.0.1:${apiServer.address().port}`;
});

after(async () => {
  await Promise.all([
    new Promise((r) => webServer.close(r)),
    new Promise((r) => apiServer.close(r)),
  ]);
});

describe('checkSite (local server)', () => {
  it('reports UP with latency and DNS for a 200 site', async () => {
    const result = await checkSite(`${base}/`);
    assert.equal(result.up, true);
    assert.equal(result.statusCode, 200);
    assert.equal(typeof result.latencyMs, 'number');
    assert.ok(result.dns.includes('127.0.0.1'));
    assert.equal(result.ssl, null); // plain HTTP
    assert.equal(result.domain, null); // IPs have no RDAP expiry
  });

  it('reports DOWN for a 500 site without throwing', async () => {
    const result = await checkSite(`${base}/broken`);
    assert.equal(result.up, false);
    assert.equal(result.statusCode, 500);
  });

  it('reports DOWN (not a crash) for a dead port', async () => {
    const result = await checkSite('http://127.0.0.1:1/', { timeoutMs: 3_000 });
    assert.equal(result.up, false);
    assert.equal(result.reachable, false);
    assert.ok(result.error);
  });
});

describe('REST API', () => {
  let createdId;

  it('health endpoint', async () => {
    const res = await fetch(`${apiBase}/api/health`);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'sitepulse');
  });

  it('POST /api/sites adds and immediately checks', async () => {
    const res = await fetch(`${apiBase}/api/sites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: base, name: 'Local Test' }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    createdId = body.id;
    assert.equal(body.name, 'Local Test');
    assert.equal(body.computed.up, true);
    assert.equal(body.computed.sslState, 'unknown');
  });

  it('POST duplicate is 409', async () => {
    const res = await fetch(`${apiBase}/api/sites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: base }),
    });
    assert.equal(res.status, 409);
  });

  it('GET list + search, PATCH, check, DELETE', async () => {
    const list = await (await fetch(`${apiBase}/api/sites?search=local`)).json();
    assert.equal(list.length, 1);

    const patchedRes = await fetch(`${apiBase}/api/sites/${createdId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alertDays: 14 }),
    });
    assert.equal((await patchedRes.json()).alertDays, 14);

    const checked = await (await fetch(`${apiBase}/api/sites/${createdId}/check`, { method: 'POST' })).json();
    assert.equal(checked.computed.up, true);
    assert.ok(checked.history.length >= 2);

    const del = await fetch(`${apiBase}/api/sites/${createdId}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const gone = await fetch(`${apiBase}/api/sites/${createdId}`);
    assert.equal(gone.status, 404);
  });

  it('serves the dashboard HTML at /', async () => {
    const res = await fetch(`${apiBase}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /SitePulse/);
  });
});
