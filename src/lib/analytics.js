/** Uptime analytics over the retained check history (Pro feature). */

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export function computeSiteAnalytics(site, { windowDays = 30, now = new Date() } = {}) {
  const since = now.getTime() - windowDays * 86_400_000;
  const history = (site.history || [])
    .filter((h) => h?.checkedAt && new Date(h.checkedAt).getTime() >= since)
    .sort((a, b) => new Date(a.checkedAt) - new Date(b.checkedAt));

  const checks = history.length;
  const upChecks = history.filter((h) => h.up).length;
  const latencies = history.map((h) => h.latencyMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);

  // Estimated downtime: gaps ending in a DOWN check, plus the gap that
  // ends when the site comes back UP (it was down during that gap).
  let downtimeMinutes = 0;
  for (let i = 1; i < history.length; i++) {
    const gapMin = (new Date(history[i].checkedAt) - new Date(history[i - 1].checkedAt)) / 60_000;
    if (!history[i].up || (history[i].up && !history[i - 1].up)) downtimeMinutes += gapMin;
  }

  const lastDown = [...history].reverse().find((h) => !h.up);

  return {
    siteId: site.id,
    name: site.name,
    url: site.url,
    windowDays,
    checks,
    upChecks,
    downChecks: checks - upChecks,
    uptimePct: checks ? Math.round((upChecks / checks) * 1000) / 10 : null,
    estimatedDowntimeMinutes: Math.round(downtimeMinutes),
    avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    p95LatencyMs: percentile(latencies, 95),
    lastDownAt: lastDown?.checkedAt || null,
    currentlyUp: site.lastCheck ? site.lastCheck.up : null,
    sslDaysLeft: site.lastCheck?.ssl?.daysLeft ?? null,
  };
}

export function computeAggregateAnalytics(perSite) {
  const checks = perSite.reduce((s, x) => s + x.checks, 0);
  const upChecks = perSite.reduce((s, x) => s + x.upChecks, 0);
  return {
    sites: perSite.length,
    checks,
    uptimePct: checks ? Math.round((upChecks / checks) * 1000) / 10 : null,
    estimatedDowntimeMinutes: perSite.reduce((s, x) => s + x.estimatedDowntimeMinutes, 0),
  };
}
