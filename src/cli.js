import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import fs from 'node:fs/promises';
import { createStore, summarize } from './lib/store.js';
import { Monitor } from './lib/monitor.js';
import { sitesToCsv, parseImportText } from './lib/exporter.js';
import { normalizeUrl } from './lib/normalize.js';
import { verifyLicense, keyPreview, FREE_LIMITS } from './lib/license.js';
import { computeSiteAnalytics, computeAggregateAnalytics } from './lib/analytics.js';
import { buildHtmlReport } from './lib/report.js';
import { dispatchAlerts } from './lib/alerts.js';
import crypto from 'node:crypto';

const relTime = (iso) => {
  if (!iso) return 'never';
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

function sslLabel(site) {
  const days = site.lastCheck?.ssl?.daysLeft;
  if (days === undefined || days === null) return chalk.gray('n/a');
  const exp = site.lastCheck.ssl.validTo ? new Date(site.lastCheck.ssl.validTo).toISOString().slice(0, 10) : '';
  const text = `${exp} (${days}d)`;
  if (days < 0) return chalk.red.bold(text + ' EXPIRED');
  if (days <= Math.min(7, site.alertDays)) return chalk.red.bold(text);
  if (days <= site.alertDays) return chalk.yellow(text);
  return chalk.green(text);
}

function statusLabel(site) {
  const c = site.lastCheck;
  if (!c) return chalk.gray('not checked');
  return c.up ? chalk.green.bold('UP') : chalk.red.bold('DOWN');
}

function printSiteDetail(site) {
  const c = site.lastCheck;
  console.log(`${chalk.bold(site.name)}  ${site.url}`);
  if (!c) { console.log(chalk.gray('  No check yet. Run: sitepulse check')); return; }
  console.log(`  Status      ${statusLabel(site)}${c.statusCode ? `  HTTP ${c.statusCode}` : ''}  ${c.latencyMs}ms`);
  if (c.error) console.log(`  ${chalk.red('Error:')} ${c.error}`);
  if (c.finalUrl && c.finalUrl !== site.url) console.log(`  ${chalk.gray('Redirects →')} ${c.finalUrl}`);
  if (c.ssl) {
    console.log(`  SSL         ${sslLabel(site)}  issuer: ${c.ssl.issuer || 'unknown'}${c.ssl.authorized ? '' : chalk.yellow(`  (invalid: ${c.ssl.authorizationError || 'self-signed'})`)}`);
  }
  if (c.domain) console.log(`  Domain      expires ${c.domain.expiresAt.slice(0, 10)} (${c.domain.daysLeft}d left)`);
  if (c.dns?.length) {
    const shown = c.dns.slice(0, 3).join(', ');
    console.log(`  DNS         ${shown}${c.dns.length > 3 ? ` (+${c.dns.length - 3} more)` : ''}`);
  }
  console.log(`  ${chalk.gray('Checked')} ${relTime(c.checkedAt)}  •  every ${site.intervalMinutes}m  •  alert < ${site.alertDays}d`);
}

async function getStore() {
  return createStore();
}

const maskSecret = (v) => (v ? `••••••••${String(v).slice(-4)}` : '(not set)');

function printLicenseStatus(store) {
  const st = store.licenseStatus();
  const settings = store.getSettings();
  if (st.isPro) {
    console.log(chalk.green.bold(`⭐ PRO — ${st.plan} license`) +
      ` for ${st.name}${st.email ? ` (${st.email})` : ''}`);
    console.log(`   Key: ${keyPreview(settings.licenseKey)} · ` +
      (st.expiresAt ? `expires ${st.expiresAt.slice(0, 10)} (${st.daysLeft}d left)` : 'never expires'));
  } else {
    console.log(chalk.gray(`Free plan — up to ${FREE_LIMITS.maxSites} sites, hourly checks. ` +
      `${store.list().length}/${FREE_LIMITS.maxSites} sites used.`));
    if (settings.licenseKey) console.log(chalk.yellow(`   Saved key problem: ${st.reason || 'invalid'}`));
    console.log('   Upgrade: ' + chalk.cyan('sitepulse license activate <KEY>'));
  }
}

export function buildProgram() {
  const program = new Command();
  program
    .name('sitepulse')
    .description('Website + SSL expiry monitor. No API key, runs locally.')
    .version('1.0.0');

  program
    .command('add <url>')
    .description('Add a website to monitor (domain or full URL)')
    .option('-n, --name <name>', 'friendly name')
    .option('-i, --interval <minutes>', 'check interval in minutes', '60')
    .option('-a, --alert-days <days>', 'warn when SSL expires within N days', '30')
    .option('-w, --webhook <url>', 'POST alerts to this webhook URL (optional, no key needed)')
    .action(async (url, opts) => {
      const store = await getStore();
      const monitor = new Monitor(store);
      const spinner = ora(`Adding ${url} and running first check…`).start();
      try {
        const site = await store.add({
          url, name: opts.name,
          intervalMinutes: Number(opts.interval),
          alertDays: Number(opts.alertDays),
          webhookUrl: opts.webhook,
        });
        const checked = await monitor.checkAndRecord(site, { notify: false });
        spinner.stop();
        printSiteDetail(checked);
      } catch (err) {
        spinner.fail(err.message);
        process.exitCode = 1;
      }
    });

  program
    .command('list')
    .description('List monitored sites')
    .option('--json', 'machine-readable JSON output')
    .action(async (opts) => {
      const store = await getStore();
      const sites = store.list().map(summarize);
      if (opts.json) { console.log(JSON.stringify(sites, null, 2)); return; }
      if (!sites.length) {
        console.log('No sites yet. Add one:  ' + chalk.cyan('sitepulse add example.com'));
        return;
      }
      const trunc = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
      const table = new Table({
        head: ['#', 'Name', 'Website', 'Status', 'HTTP', 'Latency', 'SSL expiry', 'Checked'],
        colWidths: [4, 16, 34, 9, 7, 10, 23, 11],
        wordWrap: true,
        style: { head: [], border: [], 'padding-left': 1, 'padding-right': 1 },
      });
      sites.forEach((s, i) => {
        const c = s.lastCheck;
        table.push([
          i + 1, trunc(s.name, 16), trunc(s.url, 34), statusLabel(s),
          c?.statusCode ?? '—', c ? `${c.latencyMs}ms` : '—',
          sslLabel(s), relTime(c?.checkedAt),
        ]);
      });
      console.log(table.toString());
      console.log(chalk.gray(`${sites.length} site(s). Full detail: sitepulse check <#> or sitepulse check <url>`));
    });

  program
    .command('check [target]')
    .description('Check one site (name, URL or # from list) or all sites')
    .option('--all', 'check every site (default when no target given)')
    .action(async (target, opts) => {
      const store = await getStore();
      const monitor = new Monitor(store);
      let sites;
      if (target && !opts.all) {
        const byIndex = /^\d+$/.test(target) ? store.list()[Number(target) - 1] : null;
        const found = byIndex || store.get(target);
        if (!found) { console.error(chalk.red(`Site not found: ${target}`)); process.exitCode = 1; return; }
        sites = [found];
      } else {
        sites = store.list();
      }
      if (!sites.length) { console.log('No sites to check. Add one: sitepulse add example.com'); return; }

      let down = 0; let expired = 0; let expiring = 0;
      for (const site of sites) {
        const spinner = ora(`Checking ${site.name} (${site.url})…`).start();
        const checked = await monitor.checkAndRecord(site);
        spinner.stop();
        printSiteDetail(checked);
        const days = checked.lastCheck?.ssl?.daysLeft;
        if (!checked.lastCheck?.up) down++;
        if (typeof days === 'number' && days < 0) expired++;
        else if (typeof days === 'number' && days <= checked.alertDays) expiring++;
        console.log();
      }
      console.log(chalk.bold(`Done: ${sites.length} checked, ${down} down, ${expiring} expiring soon, ${expired} expired.`));
      // Exit 1 on problems so cron/CI can alert on it.
      if (down || expired) process.exitCode = 1;
    });

  program
    .command('remove <target>')
    .alias('rm')
    .description('Remove a site by name, URL or # from list')
    .action(async (target) => {
      const store = await getStore();
      const byIndex = /^\d+$/.test(target) ? store.list()[Number(target) - 1] : null;
      const removed = await store.remove(byIndex?.id || target);
      if (!removed) { console.error(chalk.red(`Site not found: ${target}`)); process.exitCode = 1; return; }
      console.log(chalk.green(`Removed ${removed.name} (${removed.url})`));
    });

  program
    .command('watch')
    .description('Continuously monitor all sites and print alerts live (Ctrl+C to stop)')
    .option('--check-now', 'run a check right away on start (default)', true)
    .action(async () => {
      const store = await getStore();
      const monitor = new Monitor(store, { unrefTimers: false });
      monitor.startAll();
      monitor.on('event', (e) => {
        const color = e.type === 'up' ? chalk.green : e.type === 'error' ? chalk.red : chalk.yellow;
        console.log(`[${new Date(e.at).toLocaleTimeString()}] ${color(e.type.toUpperCase())} ${e.message}`);
      });
      console.log(chalk.bold('SitePulse watching…') + chalk.gray(` ${store.list().length} site(s). Ctrl+C to stop.`));
      await monitor.checkAll();
      console.log(chalk.gray('Initial checks done — future checks run on each site’s schedule.'));
      await new Promise((resolve) => {
        const stop = () => { monitor.stopAll(); resolve(); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });

  program
    .command('serve')
    .description('Start the web dashboard for normal users (http://localhost:3000)')
    .option('-p, --port <port>', 'port', '3000')
    .action(async (opts) => {
      const { startServer } = await import('./server.js');
      const { server } = await startServer({ port: Number(opts.port) });
      console.log(chalk.bold.green('\n  SitePulse dashboard is running!'));
      console.log(`  Open in your browser:  ${chalk.cyan.underline(`http://localhost:${server.address().port}`)}`);
      console.log(chalk.gray('  Press Ctrl+C to stop.\n'));
      await new Promise((resolve) => {
        const stop = () => { server.close(() => resolve()); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });

  program
    .command('stats')
    .description('Summary counts: up / down / expiring / expired')
    .action(async () => {
      const store = await getStore();
      const sites = store.list().map(summarize);
      const up = sites.filter((s) => s.computed.up === true).length;
      const down = sites.filter((s) => s.computed.up === false).length;
      const expiring = sites.filter((s) => s.computed.expiringSoon).length;
      const expired = sites.filter((s) => s.computed.expired).length;
      const lat = sites.filter((s) => s.lastCheck?.latencyMs).map((s) => s.lastCheck.latencyMs);
      const avg = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null;
      console.log([
        `Total sites     ${sites.length}`,
        `${chalk.green('Up')}             ${up}`,
        `${chalk.red('Down')}           ${down}`,
        `${chalk.yellow('Expiring soon')}  ${expiring}`,
        `${chalk.red.bold('Expired')}       ${expired}`,
        `Avg response    ${avg === null ? 'n/a' : `${avg}ms`}`,
      ].join('\n'));
    });

  program
    .command('export')
    .description('Export sites as JSON (default) or CSV')
    .option('-f, --format <fmt>', 'json | csv', 'json')
    .option('-o, --out <file>', 'write to file instead of stdout')
    .action(async (opts) => {
      const store = await getStore();
      const sites = store.list();
      const content = opts.format === 'csv' ? sitesToCsv(sites) : JSON.stringify(sites, null, 2);
      if (opts.out) {
        await fs.writeFile(opts.out, content, 'utf8');
        console.log(chalk.green(`Exported ${sites.length} site(s) to ${opts.out}`));
      } else {
        process.stdout.write(content.endsWith('\n') ? content : content + '\n');
      }
    });

  program
    .command('import <file>')
    .description('Bulk-add sites from a .txt (one URL per line), .csv or .json file')
    .option('-i, --interval <minutes>', 'check interval for imported sites', '60')
    .option('-a, --alert-days <days>', 'alert threshold days', '30')
    .action(async (file, opts) => {
      const store = await getStore();
      const monitor = new Monitor(store);
      let text;
      try { text = await fs.readFile(file, 'utf8'); }
      catch { console.error(chalk.red(`Cannot read file: ${file}`)); process.exitCode = 1; return; }
      const urls = parseImportText(text);
      if (!urls.length) { console.log('No URLs found in file.'); return; }
      let added = 0; let skipped = 0;
      for (const url of urls) {
        try { normalizeUrl(url); } catch { skipped++; continue; }
        if (store.get(url)) { skipped++; continue; }
        const spinner = ora(`Importing ${url}…`).start();
        try {
          const site = await store.add({ url, intervalMinutes: Number(opts.interval), alertDays: Number(opts.alertDays) });
          await monitor.checkAndRecord(site, { notify: false });
          spinner.succeed(`${site.name} — ${site.lastCheck?.up ? 'UP' : 'DOWN'}`);
          added++;
        } catch (err) {
          spinner.fail(`${url}: ${err.message}`);
          skipped++;
        }
      }
      console.log(chalk.bold(`Imported ${added} site(s), skipped ${skipped}.`));
    });

  /* -------- PRO: license -------- */
  const licenseCmd = new Command('license')
    .description('SitePulse PRO license management');
  licenseCmd
    .command('status')
    .description('Show current plan (free or pro)')
    .action(async () => { printLicenseStatus(await getStore()); });
  licenseCmd
    .command('activate <key>')
    .description('Activate a Pro license key (starts with SP1.)')
    .action(async (key) => {
      const result = verifyLicense(key);
      if (!result.valid) {
        console.error(chalk.red(result.reason || 'Invalid license key.'));
        process.exitCode = 1;
        return;
      }
      const store = await getStore();
      await store.updateSettings({ licenseKey: key.trim() });
      console.log(chalk.green.bold(`⭐ Pro activated — ${result.plan} plan for ${result.name}`) +
        (result.expiresAt ? ` (expires ${result.expiresAt.slice(0, 10)})` : ' (lifetime)'));
      console.log(chalk.gray('Unlimited sites, 1-minute checks, email/Telegram alerts, analytics & reports unlocked. Restart `watch`/`serve` to apply faster intervals.'));
    });
  licenseCmd
    .command('deactivate')
    .description('Remove the Pro key and return to the free plan')
    .action(async () => {
      const store = await getStore();
      await store.updateSettings({ licenseKey: null });
      console.log('Pro license removed. You are back on the free plan (max 5 sites, hourly checks).');
    });
  program.addCommand(licenseCmd);

  /* -------- PRO: alert channels -------- */
  program
    .command('alerts [action]')
    .description('PRO: configure/test email & Telegram alerts. Actions: telegram|email|digest|test|off (no action = show)')
    .option('--token <token>', 'Telegram bot token')
    .option('--bot-token <token>', 'Telegram bot token (long form)')
    .option('--chat-id <id>', 'Telegram chat ID to send alerts to')
    .option('--host <host>', 'SMTP host, e.g. smtp.gmail.com')
    .option('--port <port>', 'SMTP port (587 or 465)', '587')
    .option('--user <user>', 'SMTP username')
    .option('--pass <password>', 'SMTP password / app password')
    .option('--from <address>', 'From address')
    .option('--to <address>', 'Deliver alerts to this email')
    .option('--time <hh:mm>', 'Daily digest time, e.g. 09:00', '09:00')
    .action(async (action = '', opts) => {
      const store = await getStore();
      try {
        if (action === 'telegram') {
          store.requirePro('Telegram alerts');
          const cur = store.getSettings().alerts.telegram;
          const botToken = opts.botToken || opts.token || cur.botToken;
          const chatId = opts.chatId || cur.chatId;
          if (!botToken || !chatId) throw new Error('Usage: sitepulse alerts telegram --token <BOT_TOKEN> --chat-id <CHAT_ID>');
          await store.updateSettings({ alerts: { telegram: { enabled: true, botToken, chatId } } });
          console.log(chalk.green(`Telegram alerts ON → chat ${chatId} (token ${maskSecret(botToken)})`));
          console.log(chalk.gray('Test it with: sitepulse alerts test'));
        } else if (action === 'email') {
          store.requirePro('Email alerts');
          const cur = store.getSettings().alerts.email;
          if (!opts.host && !cur.host) throw new Error('Usage: sitepulse alerts email --host smtp.example.com --port 587 --user you@example.com --pass <app-password> --to you@example.com');
          await store.updateSettings({
            alerts: {
              email: {
                enabled: true,
                host: opts.host || cur.host,
                port: Number(opts.port || cur.port),
                user: opts.user || cur.user,
                pass: opts.pass || cur.pass,
                from: opts.from || cur.from,
                to: opts.to || cur.to || opts.user || cur.user,
              },
            },
          });
          const s = store.getSettings().alerts.email;
          console.log(chalk.green(`Email alerts ON → ${s.to} via ${s.host}:${s.port} (password ${maskSecret(s.pass)})`));
          console.log(chalk.gray('Test it with: sitepulse alerts test'));
        } else if (action === 'digest') {
          store.requirePro('Daily digest');
          await store.updateSettings({ alerts: { digest: { enabled: true, time: opts.time } } });
          console.log(chalk.green(`Daily digest ON at ${opts.time} (sent to your enabled Telegram/email channels)`));
        } else if (action === 'off') {
          await store.updateSettings({ alerts: { telegram: { enabled: false }, email: { enabled: false }, digest: { enabled: false } } });
          console.log('All Pro alert channels turned off.');
        } else if (action === 'test') {
          store.requirePro('Email / Telegram alerts');
          const results = await dispatchAlerts(store.getSettings(), {
            subject: '[SitePulse] Test alert',
            text: '✅ SitePulse test alert — your Pro alert channels are connected.',
          });
          if (!results.length) {
            console.error(chalk.yellow('No channel enabled. Run: sitepulse alerts telegram … or sitepulse alerts email …'));
            process.exitCode = 1;
            return;
          }
          for (const r of results) {
            console.log(r.ok ? chalk.green(`✔ ${r.channel} test sent`) : chalk.red(`✘ ${r.channel} failed: ${r.error}`));
          }
          if (results.some((r) => !r.ok)) process.exitCode = 1;
        } else if (!action) {
          const s = store.getSettings().alerts;
          console.log('Alert channels (PRO):');
          console.log(`  Telegram  ${s.telegram.enabled ? chalk.green('ON') : 'off'}  token=${maskSecret(s.telegram.botToken)} chat=${s.telegram.chatId || '(not set)'}`);
          console.log(`  Email     ${s.email.enabled ? chalk.green('ON') : 'off'}  ${s.email.host || '(no SMTP host)'} → ${s.email.to || '(no recipient)'} pass=${maskSecret(s.email.pass)}`);
          console.log(`  Digest    ${s.digest.enabled ? chalk.green(`ON at ${s.digest.time}`) : 'off'}`);
          if (!store.isPro()) console.log(chalk.gray('  → Activate Pro to enable sending: sitepulse license activate <KEY>'));
        } else {
          console.error(chalk.red(`Unknown alerts action "${action}". Use: telegram | email | digest | test | off`));
          process.exitCode = 1;
        }
      } catch (err) {
        console.error(chalk.red(err.message));
        process.exitCode = 1;
      }
    });

  /* -------- PRO: analytics + reports -------- */
  program
    .command('analytics')
    .description('PRO: uptime %, latency and downtime estimates per site')
    .option('--days <n>', 'look-back window in days', '30')
    .action(async (opts) => {
      const store = await getStore();
      try { store.requirePro('Uptime analytics and reports'); }
      catch (err) { console.error(chalk.red(err.message)); process.exitCode = 1; return; }
      const days = Math.min(365, Math.max(1, Number(opts.days) || 30));
      const perSite = store.list().map((s) => computeSiteAnalytics(s, { windowDays: days }));
      const agg = computeAggregateAnalytics(perSite);
      const table = new Table({
        head: ['Site', 'Uptime %', 'Checks', 'Avg', 'P95', 'Est. downtime', 'SSL days'],
        colWidths: [24, 11, 9, 10, 10, 15, 10],
        wordWrap: true,
        style: { head: [], border: [], 'padding-left': 1, 'padding-right': 1 },
      });
      for (const a of perSite) {
        table.push([a.name, a.uptimePct ?? '—', a.checks, a.avgLatencyMs ? `${a.avgLatencyMs}ms` : '—', a.p95LatencyMs ? `${a.p95LatencyMs}ms` : '—', `~${a.estimatedDowntimeMinutes}m`, a.sslDaysLeft ?? '—']);
      }
      console.log(table.toString());
      console.log(chalk.bold(`Overall (${days}d): ${agg.uptimePct ?? '—'}% uptime · ${agg.checks} checks · ~${agg.estimatedDowntimeMinutes} min estimated downtime`));
    });

  program
    .command('report')
    .description('PRO: write a printable HTML report (open in browser → Print/PDF to share with clients)')
    .option('--days <n>', 'look-back window in days', '30')
    .option('-o, --out <file>', 'output file', '')
    .action(async (opts) => {
      const store = await getStore();
      try { store.requirePro('Uptime analytics and reports'); }
      catch (err) { console.error(chalk.red(err.message)); process.exitCode = 1; return; }
      const days = Math.min(365, Math.max(1, Number(opts.days) || 30));
      const out = opts.out || `sitepulse-report-${new Date().toISOString().slice(0, 10)}.html`;
      const html = buildHtmlReport(store.list(), { windowDays: days, license: store.licenseStatus() });
      await fs.writeFile(out, html, 'utf8');
      console.log(chalk.green(`Report written to ${out}`) + chalk.gray(' — open it in a browser, then Print → Save as PDF.'));
    });

  /* -------- PRO: public status page -------- */
  program
    .command('status-page <action>')
    .description('PRO: enable|disable|show a public status page (token link, names+status only)')
    .action(async (action) => {
      const store = await getStore();
      const page = store.getSettings().statusPage;
      if (action === 'show') {
        console.log(page.enabled
          ? `Status page ON:  http://localhost:3000/status.html?token=${page.token}`
          : 'Status page is off. Enable it with: sitepulse status-page enable');
        return;
      }
      if (action === 'disable') {
        await store.updateSettings({ statusPage: { enabled: false } });
        console.log('Status page disabled.');
        return;
      }
      if (action !== 'enable') {
        console.error(chalk.red('Usage: sitepulse status-page enable|disable|show'));
        process.exitCode = 1;
        return;
      }
      try { store.requirePro('Public status page'); }
      catch (err) { console.error(chalk.red(err.message)); process.exitCode = 1; return; }
      const token = page.token || crypto.randomBytes(18).toString('hex');
      await store.updateSettings({ statusPage: { enabled: true, token } });
      console.log(chalk.green.bold('Public status page ON'));
      console.log(`  Share this link: http://localhost:3000/status.html?token=${token}`);
      console.log(chalk.gray('  (Use your server\'s real address/port if you serve it publicly.)'));
    });

  return program;
}

export async function run(argv = process.argv) {
  await buildProgram().parseAsync(argv);
}
