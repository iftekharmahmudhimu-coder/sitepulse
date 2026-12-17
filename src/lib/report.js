import { computeSiteAnalytics, computeAggregateAnalytics } from './analytics.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/**
 * Standalone, printable HTML uptime/SSL report (Pro feature).
 * Open it in any browser and Print → Save as PDF to share with clients.
 * No external assets — the file works fully offline.
 */
export function buildHtmlReport(sites, { windowDays = 30, now = new Date(), license = null } = {}) {
  const perSite = sites.map((s) => computeSiteAnalytics(s, { windowDays, now }));
  const agg = computeAggregateAnalytics(perSite);
  const generated = now.toLocaleString();

  const rows = perSite.map((a) => {
    const ssl = a.sslDaysLeft === null ? 'n/a'
      : a.sslDaysLeft < 0 ? `<span class="bad">EXPIRED (${Math.abs(a.sslDaysLeft)}d ago)</span>`
      : a.sslDaysLeft <= 7 ? `<span class="bad">${esc(a.sslDaysLeft)}d left</span>`
      : a.sslDaysLeft <= 30 ? `<span class="warn">${esc(a.sslDaysLeft)}d left</span>`
      : `${esc(a.sslDaysLeft)}d left`;
    return `<tr>
      <td><b>${esc(a.name)}</b><br><small>${esc(a.url)}</small></td>
      <td>${a.currentlyUp === null ? '—' : a.currentlyUp ? '<span class="ok">UP</span>' : '<span class="bad">DOWN</span>'}</td>
      <td>${a.uptimePct === null ? '—' : `${a.uptimePct}%`}</td>
      <td>${esc(a.checks)}</td>
      <td>${a.avgLatencyMs === null ? '—' : `${a.avgLatencyMs} ms`}</td>
      <td>${a.p95LatencyMs === null ? '—' : `${a.p95LatencyMs} ms`}</td>
      <td>${esc(a.estimatedDowntimeMinutes)} min</td>
      <td>${ssl}</td>
    </tr>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<title>SitePulse Report — ${esc(generated)}</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:2rem auto;max-width:1000px;color:#17233b;padding:0 1rem}
  h1{margin-bottom:.2rem} .sub{color:#66738c;margin-top:0}
  .cards{display:flex;gap:1rem;flex-wrap:wrap;margin:1.2rem 0}
  .card{border:1px solid #dde3ef;border-radius:10px;padding:1rem 1.4rem}
  .card .n{font-size:1.6rem;font-weight:800} .card .l{color:#66738c;font-size:.85rem}
  table{border-collapse:collapse;width:100%} th,td{border:1px solid #dde3ef;padding:.55rem .7rem;text-align:left;font-size:.92rem}
  th{background:#f4f6fb} .ok{color:#16a34a;font-weight:700} .warn{color:#b45309;font-weight:700} .bad{color:#dc2626;font-weight:700}
  .foot{color:#66738c;font-size:.85rem;margin-top:1.2rem}
</style></head><body>
<h1>💓 SitePulse — Website Health Report</h1>
<p class="sub">Generated ${esc(generated)} · last ${esc(windowDays)} days${license?.name ? ` · Pro license: ${esc(license.name)}` : ''}</p>
<div class="cards">
  <div class="card"><div class="n">${esc(agg.sites)}</div><div class="l">Websites monitored</div></div>
  <div class="card"><div class="n">${agg.uptimePct === null ? '—' : `${agg.uptimePct}%`}</div><div class="l">Overall uptime</div></div>
  <div class="card"><div class="n">${esc(agg.checks)}</div><div class="l">Checks performed</div></div>
  <div class="card"><div class="n">~${esc(agg.estimatedDowntimeMinutes)} min</div><div class="l">Estimated downtime</div></div>
</div>
<table>
<tr><th>Website</th><th>Status now</th><th>Uptime</th><th>Checks</th><th>Avg response</th><th>P95 response</th><th>Est. downtime</th><th>SSL expiry</th></tr>
${rows || '<tr><td colspan="8">No sites monitored yet.</td></tr>'}
</table>
<p class="foot">Downtime is estimated from check intervals. Generated locally by SitePulse — no data left this machine.</p>
</body></html>\n`;
}
