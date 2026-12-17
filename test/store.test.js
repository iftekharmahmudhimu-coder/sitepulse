import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore, HISTORY_LIMIT } from '../src/lib/store.js';

describe('SiteStore', () => {
  let store;
  let file;
  let added;

  before(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitepulse-'));
    file = path.join(dir, 'sites.json');
    store = await createStore(file);
  });

  it('starts empty and persists the file', async () => {
    assert.deepEqual(store.list(), []);
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(raw.sites, []);
  });

  it('adds, finds by host/url/id and rejects duplicates', async () => {
    added = await store.add({ url: 'example.com' });
    assert.equal(added.name, 'Example');
    assert.equal(added.url, 'https://example.com/');
    assert.equal(store.get('example.com').id, added.id);
    assert.equal(store.get(added.id).host, 'example.com');
    await assert.rejects(() => store.add({ url: 'www.example.com' }), /already monitored/);
  });

  it('updates settings and clamps numbers', async () => {
    const updated = await store.update(added.id, { name: 'My Example', intervalMinutes: 999999, alertDays: 7 });
    assert.equal(updated.name, 'My Example');
    assert.equal(updated.intervalMinutes, 60 * 24 * 30);
    assert.equal(updated.alertDays, 7);
  });

  it('caps history at HISTORY_LIMIT', async () => {
    const result = { checkedAt: new Date().toISOString(), up: true, statusCode: 200, latencyMs: 10, ssl: null, domain: null };
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) await store.recordCheck(added.id, result);
    const site = store.get(added.id);
    assert.equal(site.history.length, HISTORY_LIMIT);
    assert.equal(site.lastCheck.statusCode, 200);
  });

  it('survives a reload from disk', async () => {
    const reopened = await createStore(file);
    assert.equal(reopened.list().length, 1);
    assert.equal(reopened.get(added.id).name, 'My Example');
  });

  it('removes sites', async () => {
    const removed = await store.remove(added.id);
    assert.equal(removed.id, added.id);
    assert.deepEqual(store.list(), []);
  });
});
