import dns from 'node:dns/promises';
import { normalizeUrl, apexDomain, isIp, isLocalhost } from './normalize.js';
import { getCertificate, daysUntilExpiry } from './ssl.js';

const UA = 'SitePulse/1.0 (+https://github.com/) website-monitor';

/**
 * Domain (registrar) expiry via the public RDAP service — no API key needed.
 * Returns null for IPs/localhost or whenever RDAP has no answer, so this
 * feature is strictly best-effort and never fails a check.
 */
export async function checkDomainExpiry(host, { timeoutMs = 6_000 } = {}) {
  const apex = apexDomain(host);
  if (!apex || isIp(host) || isLocalhost(host)) return null;
  try {
    const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(apex)}`, {
      headers: { Accept: 'application/rdap+json', 'User-Agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const expiry = (data.events || []).find((e) => e.eventAction === 'expiration')?.eventDate;
    const registered = (data.events || []).find((e) => e.eventAction === 'registration')?.eventDate;
    if (!expiry) return null;
    return {
      domain: apex,
      expiresAt: new Date(expiry).toISOString(),
      daysLeft: daysUntilExpiry(expiry),
      registeredAt: registered ? new Date(registered).toISOString() : null,
    };
  } catch {
    return null;
  }
}

async function pingHttp(url, timeoutMs) {
  const started = Date.now();
  // One retry on transient network errors (reset/dropped connections happen
  // in the real world) — but never retry a genuine timeout or an HTTP reply.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': UA, Accept: '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Date.now() - started;
      const contentType = res.headers.get('content-type');
      try { await res.body?.cancel(); } catch { /* headers are all we need */ }
      return {
        reachable: true,
        statusCode: res.status,
        statusText: res.statusText,
        finalUrl: res.url || url,
        contentType,
        latencyMs,
        error: null,
      };
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || /timeout|abort/i.test(err?.cause?.message || err?.message || '');
      if (attempt === 0 && !timedOut) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return {
        reachable: false,
        statusCode: null,
        statusText: null,
        finalUrl: url,
        contentType: null,
        latencyMs: Date.now() - started,
        error: friendlyError(err),
      };
    }
  }
}

function friendlyError(err) {
  const msg = err?.cause?.message || err?.message || String(err);
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return 'Host not found (DNS failed)';
  if (/ECONNREFUSED/i.test(msg)) return 'Connection refused';
  if (/timeout|TimeoutError|abort/i.test(msg) || err?.name === 'TimeoutError') return 'Request timed out';
  if (/CERT|SSL|TLS|certificate/i.test(msg)) return `SSL error: ${msg}`;
  return msg;
}

/**
 * Full health check for one site: HTTP status + latency, TLS certificate,
 * domain expiry and DNS — all in parallel, all best-effort.
 * Accepts a site object or a raw URL string. Never throws.
 */
export async function checkSite(site, { timeoutMs = 12_000 } = {}) {
  const started = Date.now();
  let target;
  try {
    target = typeof site === 'string'
      ? normalizeUrl(site)
      : normalizeUrl(site.url);
  } catch (err) {
    return {
      checkedAt: new Date().toISOString(),
      up: false, reachable: false, statusCode: null, statusText: null,
      finalUrl: typeof site === 'string' ? site : site?.url || null,
      contentType: null, latencyMs: 0, totalMs: 0,
      error: err.message, dns: [], ssl: null, domain: null,
    };
  }

  const [http, ssl, domain, dnsResult] = await Promise.all([
    pingHttp(target.url, timeoutMs),
    target.protocol === 'https:'
      ? getCertificate(target.host, { port: target.port, timeoutMs })
      : Promise.resolve(null),
    checkDomainExpiry(target.host),
    dns.lookup(target.host, { all: true })
      .then((rows) => rows.map((r) => r.address))
      .catch(() => []),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    up: http.reachable && http.statusCode >= 200 && http.statusCode < 400,
    reachable: http.reachable,
    statusCode: http.statusCode,
    statusText: http.statusText,
    finalUrl: http.finalUrl,
    contentType: http.contentType,
    latencyMs: http.latencyMs,
    totalMs: Date.now() - started,
    error: http.error,
    dns: dnsResult,
    ssl,
    domain,
  };
}
