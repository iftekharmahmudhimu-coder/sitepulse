import net from 'node:net';

const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk',
  'com.bd', 'org.bd', 'edu.bd',
  'co.in', 'com.in', 'org.in',
  'com.au', 'net.au', 'org.au',
  'co.nz', 'com.br', 'co.jp', 'com.sg', 'com.hk',
  'co.kr', 'com.cn', 'com.tw', 'co.za', 'com.mx',
  'com.pl', 'co.il', 'com.pk', 'com.np', 'com.lk',
]);

export function isIp(host) {
  return net.isIP(host) !== 0;
}

export function isLocalhost(host) {
  return host === 'localhost' || host === '::1' || host.endsWith('.local');
}

/** Registrable (apex) domain, e.g. www.example.co.uk -> example.co.uk */
export function apexDomain(host) {
  if (!host || isIp(host) || isLocalhost(host)) return null;
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return null;
  const lastTwo = parts.slice(-2).join('.');
  const take = SECOND_LEVEL_SUFFIXES.has(lastTwo) ? 3 : 2;
  if (parts.length < take) return host.toLowerCase();
  return parts.slice(-take).join('.');
}

export function deriveName(host) {
  const clean = host.replace(/^www\./i, '');
  const first = clean.split('.')[0] || clean;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/**
 * Turn anything a user types ("example.com", "https://x.com/a?b=1")
 * into a canonical { url, host, protocol, port, name }.
 */
export function normalizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Website URL is required.');
  }
  let raw = input.trim().replace(/\s+/g, '');
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Invalid website URL: "${input}"`);
  }
  if (!u.hostname) throw new Error(`Invalid website URL: "${input}"`);
  u.hash = '';
  const protocol = u.protocol;
  const port = u.port ? Number(u.port) : protocol === 'https:' ? 443 : 80;
  return {
    url: u.href,
    host: u.hostname.toLowerCase(),
    protocol,
    port,
    name: deriveName(u.hostname.toLowerCase()),
  };
}

export function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
