import { EventEmitter } from 'node:events';
import { checkSite } from './checker.js';
import { dispatchAlerts, shouldSendDigest } from './alerts.js';
import { FREE_LIMITS } from './license.js';

/**
 * Monitoring engine: per-site timers, check bookkeeping, alert events
 * (up/down transitions + SSL-expiry thresholds) and optional webhooks.
 * Emits 'event' objects consumed by the CLI watch mode and the web SSE feed.
 */
export class Monitor extends EventEmitter {
  constructor(store, { unrefTimers = true } = {}) {
    super();
    this.store = store;
    this.timers = new Map();
    this.digestTimer = null;
    this.events = [];
    this.unrefTimers = unrefTimers;
  }

  recordEvent(type, message, site, check = null) {
    const event = {
      at: new Date().toISOString(),
      type, // up | down | ssl-warning | ssl-critical | ssl-expired | check | error
      message,
      siteId: site?.id || null,
      siteName: site?.name || null,
      url: site?.url || null,
      check: check ? { up: check.up, statusCode: check.statusCode, sslDaysLeft: check.ssl?.daysLeft ?? null } : null,
    };
    this.events = [event, ...this.events].slice(0, 100);
    this.emit('event', event);
    return event;
  }

  async notifyWebhook(site, event, check) {
    if (!site?.webhookUrl) return;
    try {
      await fetch(site.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'SitePulse/1.0' },
        body: JSON.stringify({ event: event.type, message: event.message, at: event.at, site: { id: site.id, name: site.name, url: site.url }, check }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch { /* webhook failures must never break monitoring */ }
  }

  /** PRO: also fan the alert out to Telegram/email channels. Free users
   *  still get per-site webhooks + dashboard/terminal alerts. */
  async notifyChannels(site, event, check) {
    await this.notifyWebhook(site, event, check);
    let settings;
    try { settings = this.store.getSettings(); } catch { return; }
    if (!this.store.isPro()) return;
    const results = await dispatchAlerts(settings, {
      subject: `[SitePulse] ${event.message}`,
      text: `${event.message}\n${site.url}\nAt: ${event.at}`,
    });
    for (const r of results) {
      if (!r.ok) this.recordEvent('error', `${r.channel} alert failed: ${r.error}`, site, check);
    }
  }

  /** PRO: send the once-a-day summary digest when its time comes. */
  async maybeSendDigest(now = new Date()) {
    let settings;
    try { settings = this.store.getSettings(); } catch { return false; }
    if (!shouldSendDigest({ digest: settings.alerts?.digest, isPro: this.store.isPro() }, now)) return false;

    const sites = this.store.list();
    const lines = sites.map((s) => {
      const c = s.lastCheck;
      const ssl = c?.ssl ? `SSL ${c.ssl.daysLeft}d left` : 'SSL n/a';
      return `- ${s.name}: ${c ? (c.up ? 'UP' : 'DOWN') : 'not checked'} (${c?.latencyMs ?? '—'}ms, ${ssl})`;
    });
    const down = sites.filter((s) => s.lastCheck && !s.lastCheck.up).length;
    const text = `💓 SitePulse daily digest — ${sites.length} sites, ${down} down\n${lines.join('\n')}`;
    const results = await dispatchAlerts(settings, { subject: 'SitePulse daily digest', text });
    if (results.some((r) => r.ok)) {
      await this.store.updateSettings({ alerts: { digest: { lastSentAt: now.toISOString() } } });
      this.recordEvent('digest', `Daily digest sent (${results.filter((r) => r.ok).map((r) => r.channel).join(', ')})`, null);
      return true;
    }
    return false;
  }

  /** Run one check, persist it, fire transition/expiry alerts. */
  async checkAndRecord(site, { notify = true } = {}) {
    const before = this.store.get(site.id) || site;
    const prevCheck = before.lastCheck;
    const result = await checkSite(before);
    const updated = await this.store.recordCheck(site.id, result);

    if (!notify || !updated) return updated;

    const fired = [];
    const fire = async (type, message) => {
      const event = this.recordEvent(type, message, updated, result);
      fired.push(event);
      await this.notifyChannels(updated, event, result);
    };

    if (prevCheck && prevCheck.up && !result.up) {
      await fire('down', `${updated.name} is DOWN${result.error ? ` — ${result.error}` : ` (HTTP ${result.statusCode})`}`);
    } else if (prevCheck && !prevCheck.up && result.up) {
      await fire('up', `${updated.name} is back UP (HTTP ${result.statusCode}, ${result.latencyMs}ms)`);
    }

    const days = result.ssl?.daysLeft;
    const prevDays = prevCheck?.ssl?.daysLeft;
    if (typeof days === 'number') {
      const crossed = (threshold) =>
        days <= threshold && !(typeof prevDays === 'number' && prevDays <= threshold);
      if (days < 0 && crossed(-1)) {
        await fire('ssl-expired', `${updated.name} SSL certificate EXPIRED ${Math.abs(days)}d ago`);
      } else if (days <= Math.min(7, updated.alertDays) && crossed(Math.min(7, updated.alertDays))) {
        await fire('ssl-critical', `${updated.name} SSL expires in ${days}d — renew now!`);
      } else if (days <= updated.alertDays && crossed(updated.alertDays)) {
        await fire('ssl-warning', `${updated.name} SSL expires in ${days} days`);
      }
    }
    await this.maybeSendDigest().catch(() => {});
    return updated;
  }

  /** Free plan: never schedule faster than the free minimum, even if an
   *  old/fast config appears after a downgrade. */
  effectiveIntervalMinutes(site) {
    const wanted = Math.max(1, site.intervalMinutes || 60);
    return this.store.isPro() ? wanted : Math.max(wanted, FREE_LIMITS.minIntervalMinutes);
  }

  start(site) {
    this.stop(site.id);
    if (!site.enabled) return;
    const ms = this.effectiveIntervalMinutes(site) * 60_000;
    const timer = setInterval(() => {
      this.checkAndRecord(site).catch((err) =>
        this.recordEvent('error', `${site.name} check failed: ${err.message}`, site));
    }, ms);
    if (this.unrefTimers) timer.unref?.();
    this.timers.set(site.id, timer);
  }

  stop(id) {
    const timer = this.timers.get(id);
    if (timer) clearInterval(timer);
    this.timers.delete(id);
  }

  startAll() {
    for (const site of this.store.list()) this.start(site);
    if (this.digestTimer) clearInterval(this.digestTimer);
    this.digestTimer = setInterval(() => { this.maybeSendDigest().catch(() => {}); }, 60_000);
    if (this.unrefTimers) this.digestTimer.unref?.();
  }

  stopAll() {
    for (const id of [...this.timers.keys()]) this.stop(id);
    if (this.digestTimer) clearInterval(this.digestTimer);
    this.digestTimer = null;
  }

  restart(site) {
    this.start(site);
  }

  async checkAll() {
    const results = [];
    for (const site of this.store.list()) {
      if (!site.enabled) continue;
      results.push(await this.checkAndRecord(site));
    }
    return results;
  }
}
