import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, apexDomain, isIp } from '../src/lib/normalize.js';
import { daysUntilExpiry, sslStatus } from '../src/lib/ssl.js';
import { parseImportText, sitesToCsv } from '../src/lib/exporter.js';

describe('normalizeUrl', () => {
  it('adds https:// when missing', () => {
    const n = normalizeUrl('example.com');
    assert.equal(n.url, 'https://example.com/');
    assert.equal(n.host, 'example.com');
    assert.equal(n.port, 443);
    assert.equal(n.name, 'Example');
  });

  it('keeps http and custom ports, strips hash', () => {
    const n = normalizeUrl('http://localhost:8080/app#top');
    assert.equal(n.url, 'http://localhost:8080/app');
    assert.equal(n.port, 8080);
  });

  it('rejects empty and invalid input', () => {
    assert.throws(() => normalizeUrl(''));
    assert.throws(() => normalizeUrl('   '));
    assert.throws(() => normalizeUrl('http://'));
  });
});

describe('apexDomain', () => {
  it('takes last two labels by default', () => {
    assert.equal(apexDomain('www.shop.example.com'), 'example.com');
  });
  it('takes three labels for second-level suffixes', () => {
    assert.equal(apexDomain('www.example.co.uk'), 'example.co.uk');
    assert.equal(apexDomain('shop.example.com.bd'), 'example.com.bd');
  });
  it('returns null for IPs and localhost', () => {
    assert.equal(apexDomain('127.0.0.1'), null);
    assert.equal(apexDomain('localhost'), null);
    assert.equal(isIp('8.8.8.8'), true);
  });
});

describe('ssl helpers', () => {
  it('computes days until expiry', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    assert.equal(daysUntilExpiry('2026-01-11T00:00:00Z', now), 10);
    assert.equal(daysUntilExpiry('2025-12-31T00:00:00Z', now), -1);
  });
  it('classifies urgency', () => {
    assert.equal(sslStatus(90, 30), 'ok');
    assert.equal(sslStatus(20, 30), 'warning');
    assert.equal(sslStatus(3, 30), 'critical');
    assert.equal(sslStatus(-2, 30), 'expired');
    assert.equal(sslStatus(null, 30), 'unknown');
  });
});

describe('import parsing + csv export', () => {
  it('parses lines, csv and json', () => {
    assert.deepEqual(parseImportText('a.com\nb.com'), ['a.com', 'b.com']);
    assert.deepEqual(parseImportText('url,name\na.com,A'), ['a.com']);
    assert.deepEqual(parseImportText('["a.com","b.com"]'), ['a.com', 'b.com']);
  });
  it('exports csv with header and escaping', () => {
    const csv = sitesToCsv([{ name: 'My, Site', url: 'https://x.com/', lastCheck: { up: true, statusCode: 200, latencyMs: 42, ssl: { validTo: '2027-01-01', daysLeft: 300 }, domain: null, checkedAt: '2026-01-01' } }]);
    assert.match(csv, /^name,url,up/);
    assert.match(csv, /"My, Site"/);
  });
});
