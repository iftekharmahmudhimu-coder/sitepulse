import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseSitesInput, parseBool, evaluate, formatSummary, runChecks } from '../scripts/action-check.js';

describe('action input parsing', () => {
  it('parses comma/newline/semicolon lists, trims and de-dupes', () => {
    assert.deepEqual(
      parseSitesInput('example.com, https://github.com\n example.com; shop.dev '),
      ['example.com', 'https://github.com', 'shop.dev'],
    );
    assert.deepEqual(parseSitesInput(''), []);
    assert.deepEqual(parseSitesInput('# just a comment'), []);
  });

  it('parses booleans with fallbacks', () => {
    assert.equal(parseBool('true'), true);
    assert.equal(parseBool('FALSE'), false);
    assert.equal(parseBool('', true), true);
    assert.equal(parseBool(undefined, false), false);
  });
});

describe('action evaluation', () => {
  const rows = [
    { up: true, ssl: { daysLeft: 90 } },
    { up: false, ssl: null },
    { up: true, ssl: { daysLeft: 10 } },
    { up: true, ssl: { daysLeft: -2 } },
  ];

  it('counts up/down/expiring/expired', () => {
    const c = evaluate(rows, { alertDays: 30 });
    assert.deepEqual(
      { total: c.total, up: c.up, down: c.down, expiring: c.expiring, expired: c.expired },
      { total: 4, up: 3, down: 1, expiring: 1, expired: 1 },
    );
  });

  it('fails on down by default, on expiring only when asked', () => {
    assert.equal(evaluate(rows, { alertDays: 30 }).shouldFail, true);
    assert.equal(evaluate([rows[0]], { alertDays: 30 }).shouldFail, false);
    assert.equal(evaluate([rows[2]], { alertDays: 30 }).shouldFail, false);
    assert.equal(evaluate([rows[2]], { alertDays: 30, failOnDown: false, failOnExpiring: true }).shouldFail, true);
    assert.equal(evaluate([rows[3]], { alertDays: 30, failOnExpiring: true }).shouldFail, true);
  });
});

describe('action summary markdown', () => {
  it('renders a table with status and SSL info', () => {
    const rows = [{
      name: 'Example', url: 'https://example.com/', up: true, statusCode: 200,
      latencyMs: 42, ssl: { validTo: '2027-01-01T00:00:00.000Z', daysLeft: 90 }, domain: null,
    }];
    const md = formatSummary(rows, evaluate(rows, {}), 30);
    assert.match(md, /SitePulse Monitor/);
    assert.match(md, /UP/);
    assert.match(md, /2027-01-01 \(90d\)/);
  });
});

describe('runChecks against a local server', () => {
  it('checks real URLs end-to-end', async () => {
    const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${server.address().port}/`;
      const rows = await runChecks([base]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].up, true);
      assert.equal(rows[0].statusCode, 200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
