import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeUrl, clampInt } from './normalize.js';
import {
  FREE_LIMITS, PRO_LIMITS, verifyLicense, proError, proLimitError,
} from './license.js';

export const HISTORY_LIMIT = FREE_LIMITS.historyLimit;
export { FREE_LIMITS, PRO_LIMITS };

export function defaultSettings() {
  return {
    licenseKey: null,
    alerts: {
      telegram: { enabled: false, botToken: '', chatId: '' },
      email: { enabled: false, host: '', port: 587, user: '', pass: '', from: '', to: '', secure: false },
      digest: { enabled: false, time: '09:00', lastSentAt: null },
    },
    statusPage: { enabled: false, token: null },
  };
}

function mergeSettings(target, patch) {
  if (!patch || typeof patch !== 'object') return target;
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        target[key] && typeof target[key] === 'object') {
      mergeSettings(target[key], value);
    } else if (value !== undefined) {
      target[key] = value;
    }
  }
  return target;
}

export function defaultDataFile() {
  return process.env.SITEPULSE_DATA || path.join(process.cwd(), 'data', 'sites.json');
}

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

/** example.com and www.example.com are the same monitored site to a user. */
const canonicalHost = (host) => String(host || '').toLowerCase().replace(/^www\./, '');
const sameHost = (a, b) => canonicalHost(a) === canonicalHost(b) && canonicalHost(a) !== '';

/**
 * Tiny JSON-file store. The CLI, the watch loop and the web dashboard
 * all share the same file, so state survives restarts with zero setup.
 */
export class SiteStore {
  constructor(filePath = defaultDataFile()) {
    this.file = filePath;
    this.data = { sites: [], settings: defaultSettings() };
  }

  async init() {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = {
        sites: Array.isArray(parsed.sites) ? parsed.sites : [],
        settings: mergeSettings(defaultSettings(), parsed.settings || {}),
      };
    } catch {
      this.data = { sites: [], settings: defaultSettings() };
      await this.save();
    }
    return this;
  }

  /* -------- settings + Pro licensing -------- */

  getSettings() {
    return clone(this.data.settings);
  }

  async updateSettings(patch) {
    mergeSettings(this.data.settings, patch || {});
    await this.save();
    return this.getSettings();
  }

  licenseStatus() {
    return verifyLicense(this.data.settings?.licenseKey);
  }

  isPro() {
    return this.licenseStatus().isPro;
  }

  historyLimit() {
    return this.isPro() ? PRO_LIMITS.historyLimit : FREE_LIMITS.historyLimit;
  }

  requirePro(feature) {
    if (!this.isPro()) throw proError(feature);
  }

  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await fs.rename(tmp, this.file);
  }

  list() {
    return this.data.sites.map(clone);
  }

  get(idOrUrlOrHost) {
    if (!idOrUrlOrHost) return null;
    const q = String(idOrUrlOrHost);
    let normalized = null;
    try { normalized = normalizeUrl(q); } catch { /* plain id/host lookup */ }
    const found = this.data.sites.find((s) =>
      s.id === q ||
      s.url === q ||
      sameHost(s.host, q) ||
      (normalized && (s.url === normalized.url || sameHost(s.host, normalized.host))));
    return found ? clone(found) : null;
  }

  async add(input = {}) {
    const n = normalizeUrl(input.url);
    const existing = this.data.sites.find((s) => s.url === n.url || sameHost(s.host, n.host));
    if (existing) {
      const err = new Error(`"${existing.name}" (${existing.url}) is already monitored.`);
      err.code = 'DUPLICATE';
      err.existingId = existing.id;
      throw err;
    }
    const intervalMinutes = clampInt(input.intervalMinutes, 60, 1, 60 * 24 * 30);
    if (!this.isPro()) {
      if (this.data.sites.length >= FREE_LIMITS.maxSites) {
        throw proLimitError(input.name || n.name);
      }
      if (intervalMinutes < FREE_LIMITS.minIntervalMinutes) {
        throw proError(`Checks more often than every ${FREE_LIMITS.minIntervalMinutes} minutes`);
      }
    }
    const site = {
      id: crypto.randomUUID(),
      name: (input.name || '').trim() || n.name,
      url: n.url,
      host: n.host,
      protocol: n.protocol,
      intervalMinutes,
      alertDays: clampInt(input.alertDays, 30, 0, 3650),
      webhookUrl: (input.webhookUrl || '').trim() || null,
      enabled: input.enabled !== false,
      demo: Boolean(input.demo),
      createdAt: new Date().toISOString(),
      lastCheck: null,
      history: [],
    };
    this.data.sites.push(site);
    await this.save();
    return clone(site);
  }

  async update(id, patch = {}) {
    const site = this.data.sites.find((s) => s.id === id);
    if (!site) return null;
    if (patch.url !== undefined) {
      const n = normalizeUrl(patch.url);
      const clash = this.data.sites.find((s) => s.id !== id && (s.url === n.url || sameHost(s.host, n.host)));
      if (clash) throw new Error(`"${clash.name}" (${clash.url}) is already monitored.`);
      site.url = n.url; site.host = n.host; site.protocol = n.protocol;
    }
    if (patch.name !== undefined) site.name = String(patch.name).trim() || site.name;
    if (patch.intervalMinutes !== undefined) {
      const next = clampInt(patch.intervalMinutes, site.intervalMinutes, 1, 60 * 24 * 30);
      if (next < FREE_LIMITS.minIntervalMinutes && !this.isPro()) {
        throw proError(`Checks more often than every ${FREE_LIMITS.minIntervalMinutes} minutes`);
      }
      site.intervalMinutes = next;
    }
    if (patch.alertDays !== undefined) {
      site.alertDays = clampInt(patch.alertDays, site.alertDays, 0, 3650);
    }
    if (patch.webhookUrl !== undefined) site.webhookUrl = String(patch.webhookUrl).trim() || null;
    if (patch.enabled !== undefined) site.enabled = Boolean(patch.enabled);
    await this.save();
    return clone(site);
  }

  async remove(idOrUrlOrHost) {
    const site = this.get(idOrUrlOrHost);
    if (!site) return null;
    this.data.sites = this.data.sites.filter((s) => s.id !== site.id);
    await this.save();
    return site;
  }

  async recordCheck(id, result) {
    const site = this.data.sites.find((s) => s.id === id);
    if (!site) return null;
    site.lastCheck = clone(result);
    site.history = [...(site.history || []), clone(result)].slice(-this.historyLimit());
    await this.save();
    return clone(site);
  }
}

export async function createStore(filePath) {
  return new SiteStore(filePath).init();
}

/** Derived, UI-friendly summary attached to every site the API returns. */
export function summarize(site) {
  const last = site.lastCheck;
  const sslDays = last?.ssl?.daysLeft ?? null;
  const domainDays = last?.domain?.daysLeft ?? null;
  const alertDays = site.alertDays ?? 30;
  let sslState = 'unknown';
  if (sslDays !== null) {
    if (sslDays < 0) sslState = 'expired';
    else if (sslDays <= Math.min(7, alertDays)) sslState = 'critical';
    else if (sslDays <= alertDays) sslState = 'warning';
    else sslState = 'ok';
  }
  return {
    ...site,
    computed: {
      up: last ? last.up : null,
      sslDays,
      sslState,
      domainDays,
      expiringSoon: sslState === 'warning' || sslState === 'critical',
      expired: sslState === 'expired',
    },
  };
}
