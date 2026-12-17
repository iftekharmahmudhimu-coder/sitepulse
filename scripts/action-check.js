#!/usr/bin/env node
/**
 * Entry point for the SitePulse GitHub Action (see action.yml).
 * One-shot CI check: reads sites from env inputs, checks each site once
 * (HTTP status/latency, SSL expiry, domain expiry, DNS), writes step
 * outputs + a job-summary table, and exits non-zero when the configured
 * failure conditions match. Uses only Node built-ins via src/lib/checker.js,
 * so the action needs no `npm install` step on the runner.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSite } from '../src/lib/checker.js';
import { normalizeUrl } from '../src/lib/normalize.js';
import { parseImportText } from '../src/lib/exporter.js';

/** "a.com, b.com\nc.com" -> ['a.com','b.com','c.com'] (trimmed, de-duped) */
export function parseSitesInput(raw) {
  const parts = String(raw || '').split(/[,\n;]+/).map((s) => s.trim()).filter(Boolean)
    .filter((s) => !s.startsWith('#'));
  return [...new Set(parts)];
}

export function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['true', '1', 'yes'].includes(String(value).trim().toLowerCase());
}

/** Count outcomes and decide the exit result. Pure + unit-tested. */
export function evaluate(rows, { alertDays = 30, failOnDown = true, failOnExpiring = false } = {}) {
  let up = 0; let down = 0; let expiring = 0; let expired = 0;
  for (const r of rows) {
    if (r.up) up++; else down++;
    const days = r.ssl?.daysLeft;
    if (typeof days === 'number') {
      if (days < 0) expired++;
      else if (days <= alertDays) expiring++;
    }
  }
  const shouldFail = (failOnDown && down > 0) || (failOnExpiring && (expiring > 0 || expired > 0));
  return { total: rows.length, up, down, expiring, expired, shouldFail };
}

const mdCell = (v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function formatSummary(rows, counts, alertDays) {
  const body = rows.map((r) => {
    const ssl = r.ssl
      ? `${r.ssl.validTo.slice(0, 10)} (${r.ssl.daysLeft}d)`
      : 'n/a';
    const sslCell = r.ssl && r.ssl.daysLeft < 0 ? `**${ssl} EXPIRED**`
      : r.ssl && r.ssl.daysLeft <= alertDays ? `**${ssl}**` : ssl;
    return `| ${mdCell(r.name)} (${mdCell(r.url)}) | ${r.up ? '🟢 UP' : '🔴 DOWN'} | ${r.statusCode ?? '—'} | ${r.latencyMs}ms | ${sslCell} | ${r.domain ? `${r.domain.expiresAt.slice(0, 10)} (${r.domain.daysLeft}d)` : 'n/a'} |`;
  }).join('\n');
  return [
    '## 💓 SitePulse Monitor',
    '',
    `**${counts.up}/${counts.total} sites up** · ${counts.down} down · ${counts.expiring + counts.expired} SSL expiring within ${alertDays}d (${counts.expired} already expired)`,
    '',
    '| Site | Status | HTTP | Latency | SSL expiry | Domain expiry |',
    '|---|---|---|---|---|---|',
    body,
    '',
  ].join('\n');
}

export async function runChecks(sites) {
  return Promise.all(sites.map(async (site) => {
    let name = site;
    try { name = normalizeUrl(site).name; } catch { /* keep raw label */ }
    const result = await checkSite(site);
    return { name, url: result.finalUrl || site, ...result };
  }));
}

async function main() {
  const env = process.env;
  const alertDays = Math.min(3650, Math.max(0, Number(env.INPUT_ALERT_DAYS) || 30));
  const failOnDown = parseBool(env.INPUT_FAIL_ON_DOWN, true);
  const failOnExpiring = parseBool(env.INPUT_FAIL_ON_EXPIRING, false);

  let sites = parseSitesInput(env.INPUT_SITES);
  if (env.INPUT_SITES_FILE?.trim()) {
    const filePath = path.resolve(env.GITHUB_WORKSPACE || process.cwd(), env.INPUT_SITES_FILE.trim());
    try {
      sites = [...sites, ...parseImportText(await fs.readFile(filePath, 'utf8'))];
    } catch {
      console.error(`::error::SitePulse: cannot read sites-file "${env.INPUT_SITES_FILE}" (${filePath})`);
      process.exit(1);
    }
    sites = [...new Set(sites)];
  }
  if (!sites.length) {
    console.error('::error::SitePulse: no sites to check. Provide the `sites` input and/or `sites-file`.');
    process.exit(1);
  }

  console.log(`SitePulse: checking ${sites.length} site(s) (alert < ${alertDays}d)…`);
  const rows = await runChecks(sites);
  const counts = evaluate(rows, { alertDays, failOnDown, failOnExpiring });

  for (const r of rows) {
    const ssl = r.ssl ? `SSL ${r.ssl.daysLeft}d left (${r.ssl.validTo.slice(0, 10)})` : 'no SSL';
    console.log(`${r.up ? '✅' : '❌'} ${r.name} ${r.url} — HTTP ${r.statusCode ?? '—'}, ${r.latencyMs}ms, ${ssl}${r.error ? `, error: ${r.error}` : ''}`);
  }

  if (env.GITHUB_OUTPUT) {
    const out = [
      `up-count=${counts.up}`,
      `down-count=${counts.down}`,
      `expiring-count=${counts.expiring}`,
      `expired-count=${counts.expired}`,
      `total-count=${counts.total}`,
      '',
    ].join('\n');
    await fs.appendFile(env.GITHUB_OUTPUT, out, 'utf8');
  }
  if (env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(env.GITHUB_STEP_SUMMARY, formatSummary(rows, counts, alertDays), 'utf8');
  }

  if (counts.shouldFail) {
    const reasons = [];
    if (failOnDown && counts.down) reasons.push(`${counts.down} site(s) down`);
    if (failOnExpiring && counts.expiring + counts.expired) reasons.push(`${counts.expiring + counts.expired} SSL certificate(s) expiring/expired`);
    console.error(`::error::SitePulse check failed: ${reasons.join(', ')}.`);
    process.exit(1);
  }
  console.log('SitePulse: all checks passed.');
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`::error::SitePulse: ${err.message || err}`);
    process.exit(1);
  });
}
