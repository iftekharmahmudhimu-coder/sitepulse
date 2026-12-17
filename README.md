# 💓 SitePulse — Website & SSL Expiry Monitor

Know **before** your website goes down, and **before** its SSL certificate expires.

- 🔑 **No API key, no AI, no account** — everything runs locally on your own computer
- 🖥️ **For normal users:** simple web dashboard — type a website, done
- ⌨️ **For developers:** full CLI (`add`, `list`, `check`, `watch`, `export`, `import`, webhooks, CI-friendly exit codes)
- 🛡️ Checks every site for: **online/offline, HTTP status, response time, SSL expiry + issuer, domain (registrar) expiry, DNS**
- 🔔 Alerts when a site goes down, comes back up, or its SSL crosses your warning threshold — in the terminal, in the dashboard (live), or via your own webhook URL

> Built for freelancers/agencies watching client sites, bloggers, shop owners, and developers who are tired of finding out about an expired certificate from an angry customer.

---

## 🚀 Quick start (normal users — web dashboard)

You need [Node.js 18+](https://nodejs.org).

```bash
git clone https://github.com/YOUR-USERNAME/sitepulse.git
cd sitepulse
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

1. Type a website (e.g. `yourshop.com`) — `https://` is added automatically
2. Pick how often to check (1 hour recommended) and your SSL warning window (30 days recommended)
3. Click **Start monitoring →** — it checks immediately and then on schedule

On the very first run the dashboard is seeded with 3 sample sites (Example, Google, GitHub) so you can see it working instantly — just delete them.

## ⌨️ Developer CLI

```bash
npm install
npm link            # optional: makes `sitepulse` available everywhere
# — or run without linking:  node bin/sitepulse.js <command>
```

| Command | What it does |
|---|---|
| `sitepulse add example.com` | Add a site + run its first check now |
| `sitepulse add shop.com --name "My Shop" --interval 15 --alert-days 14 -w https://hooks.example.com/alert` | Add with custom name, 15-min checks, 14-day SSL warning, webhook alerts |
| `sitepulse list` | Table of all sites: status, HTTP code, latency, SSL expiry, last checked |
| `sitepulse list --json` | Machine-readable output for scripts |
| `sitepulse check` | Check all sites with details (SSL issuer, domain expiry, DNS, redirects) |
| `sitepulse check 2` / `sitepulse check example.com` | Check one site by list number, name or URL |
| `sitepulse watch` | Keep monitoring and print alerts live (Ctrl+C to stop) |
| `sitepulse serve --port 3000` | Start the web dashboard |
| `sitepulse stats` | Up / down / expiring / expired counts + average response |
| `sitepulse remove example.com` | Remove a site (alias: `rm`) |
| `sitepulse export --format csv --out sites.csv` | Export JSON or CSV (great for spreadsheets/reports) |
| `sitepulse import sites.txt` | Bulk-add from a `.txt` (one URL/line), `.csv`, or `.json` file — see `examples/sites.txt` |

**Exit codes:** `check` exits with code `1` if any site is down or its SSL has expired — so cron jobs and CI pipelines can alert on failures.

**Options:** `--interval <minutes>` (1 min … 30 days), `--alert-days <days>` (default 30), `--webhook <url>` receives `POST {"event":"down"|"ssl-warning"|…}` JSON. No key needed — point it at Slack/Discord/Telegram-if-you-like webhooks or your own endpoint.

## ⭐ PRO features & licensing

SitePulse is **free for up to 5 websites with hourly checks**. PRO unlocks:

| Feature | Free | PRO |
|---|---|---|
| Websites | 5 | **Unlimited** |
| Check interval | ≥ 60 min | **1 minute** |
| History kept per site | 100 checks | **5,000 checks** |
| Alerts | Dashboard + per-site webhook | **+ Email (own SMTP), Telegram (own bot), daily digest** |
| Uptime analytics | — | **Uptime %, p95 latency, downtime estimates (30d)** |
| Client reports | — | **Printable HTML report (→ PDF)** |
| Public status page | — | **Token link with names + up/down only** |

Licensing is **offline and signed** (Ed25519): keys look like `SP1.eyJ…`, are verified by the public key embedded in the app, and need **no server and no API key** from anyone.

### For users — activate PRO

```bash
sitepulse license activate SP1.your-key-here
sitepulse license status
sitepulse license deactivate
# …or paste the key into the ⭐ PRO panel in the web dashboard
```

### PRO commands

```bash
# Alert channels — you supply your OWN bot/SMTP, SitePulse hosts nothing
sitepulse alerts telegram --token <BOT_TOKEN_FROM_@BotFather> --chat-id <YOUR_CHAT_ID>
sitepulse alerts email --host smtp.gmail.com --port 587 --user you@gmail.com --pass <APP_PASSWORD> --to you@gmail.com
sitepulse alerts digest --time 09:00     # daily summary to the channels above
sitepulse alerts test                    # send a test alert to every enabled channel
sitepulse alerts                         # show (masked) current config

sitepulse analytics --days 30            # uptime %, avg/p95 latency, est. downtime
sitepulse report --days 30 --out report.html   # open in browser → Print → Save as PDF
sitepulse status-page enable             # prints a shareable /status.html?token=… link
sitepulse status-page disable|show
```

### For the author — issue keys (how you get paid)

One-time setup creates your signing keypair (private key stays in the git-ignored
`.sitepulse-license-private.pem` — **back it up, never commit/share it**; only the
public key is embedded in the app):

```bash
npm run license:setup     # already done for this repo — re-run anytime, it's safe
npm run license:generate -- --name "Jane Doe" --email jane@example.com --plan yearly
npm run license:generate -- --name "Owner" --email you@example.com --plan lifetime
npm run license:generate -- --email a@b.com --plan monthly    # 30 days
```

Suggested pricing: **PRO Lifetime $19** (early-bird, normal $29) and/or **PRO
Yearly $12/year**, sold via Gumroad, Lemon Squeezy, Polar, or GitHub Sponsors —
paste your product URL into `UPGRADE_URL` at the top of `public/app.js` and the
dashboard's Upgrade buttons will link straight to checkout. Pre-generate keys
in bulk (`license:generate`, one per line) and upload them as the product's
license-key list; those platforms deliver a unique key automatically after
payment, and buyers activate it here — no server for you to run. Larger agency
packs (10 client sites etc.) are just higher-limit keys if you later add plans.

### Where is my data?

`data/sites.json` in the folder you run the command from (override with `SITEPULSE_DATA=/path/to/file.json`). Delete that folder/file to reset everything. It contains your sites and up to 100 past checks per site (used for the response-time chart).

## 🌐 Web dashboard features

- Big simple **add form** (accepts `yourwebsite.com` — no typing `https://` needed)
- **Bulk add**: paste many websites at once, one per line
- Stat cards: watched / online / offline / SSL expiring / average response
- Per-site cards: online pill, response ms, HTTP code, **SSL countdown box** (green → amber → red → expired), domain expiry, last-checked time, and a **sparkline chart** of response history
- Search, filter (online / offline / expiring), sort (urgent expiry first by default)
- **Check now**, **Edit** (name, URL, interval, alert days, pause), **Remove** per site
- **Live updates** over Server-Sent Events — alerts pop up as toasts without refreshing
- **Check all now** button, **Export CSV**, dark mode (remembered), fully responsive/mobile-friendly

## 🔌 REST API (for integrations)

| Endpoint | Description |
|---|---|
| `GET /api/health` | `{ ok, sites, uptimeSeconds }` |
| `GET /api/sites?search=&status=all\|up\|down\|expiring&sort=expiry\|name\|latency\|newest` | List sites (with computed SSL status) |
| `POST /api/sites` | Add `{ url, name?, intervalMinutes?, alertDays?, webhookUrl? }` — runs an immediate check, returns `201` |
| `GET /api/sites/:id` | One site |
| `PATCH /api/sites/:id` | Update name/url/interval/alertDays/webhook/enabled |
| `DELETE /api/sites/:id` | Remove (+ stops its timer) |
| `POST /api/sites/:id/check` | Check one site now |
| `POST /api/check-all` | Check every enabled site |
| `GET /api/sites/:id/history` | Up to 100 past checks |
| `POST /api/import` | `{ urls:[…] }` or `{ text:"a.com\nb.com" }` bulk add |
| `GET /api/export?format=json\|csv` | Download all sites |
| `GET /api/events` | Server-Sent Events stream of alerts |
| `GET /api/recent-events` | Last 100 alert events as JSON |

Errors are JSON: `{ "error": "…" }` with `400` invalid input, `404` not found, `409` duplicate site.

## 🏗️ How it works

```
bin/sitepulse.js ──> src/cli.js ──────────────┐
                                              ├─> src/lib/store.js    (data/sites.json)
src/server.js ──> Express API + SSE ──────────┤
        │                                     └─> src/lib/monitor.js  (per-site timers, alerts, webhooks)
        └─> public/ (dashboard)                      │
                                                     └─> src/lib/checker.js
                                                           ├─ HTTP fetch (status, latency, redirects)
                                                           ├─ TLS socket → certificate expiry/issuer (src/lib/ssl.js)
                                                           ├─ RDAP (rdap.org) → domain expiry — no key
                                                           └─ DNS lookup
```

**Dependencies (all there is):** `express`, `cors`, `commander`, `chalk`, `ora`, `cli-table3`, `nodemailer` (Pro email alerts). No database, no build step, no frontend framework — vanilla HTML/CSS/JS. Node ≥ 18 (uses built-in `fetch`).

**Privacy:** your site list and history stay in `data/sites.json` on your machine. Checks only talk to the websites you monitor, plus one public RDAP lookup per domain for expiry dates.

## ⚙️ GitHub Action (CI) — also on GitHub Marketplace

The same checker ships as a composite GitHub Action (`action.yml`): add it to
any workflow (this repo monitors itself hourly with it — see
`.github/workflows/sitepulse-monitor.yml`) and it fails the build when a site
is down or its SSL certificate is about to expire. No API key; runs on the
default Node ≥ 18 hosted runners with no install step.

```yaml
name: Website & SSL check
on:
  schedule:
    - cron: '23 * * * *'   # hourly
  workflow_dispatch:
permissions:
  contents: read
jobs:
  sitecheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: iftekharmahmudhimu-coder/sitepulse@v1
        with:
          sites: |
            example.com
            https://github.com
          alert-days: '30'
          fail-on-down: 'true'
          fail-on-expiring: 'false'
```

| Input | Default | Meaning |
|---|---|---|
| `sites` | — | Comma/newline-separated websites (`https://` added if missing) |
| `sites-file` | — | Path in your repo to a `.txt`/`.csv`/`.json` site list (`#` comments ok) |
| `alert-days` | `30` | Count certs expiring within N days as "expiring" |
| `fail-on-down` | `true` | Exit 1 if any site is down |
| `fail-on-expiring` | `false` | Exit 1 if any cert is expiring/expired |

Outputs: `up-count`, `down-count`, `expiring-count`, `expired-count`,
`total-count` — plus a results table in the job's Step Summary. The action
performs one-shot checks (no stored history), so the app's free-tier site
limit doesn't apply to it; use the dashboard/`watch` for historical uptime.

## 🧪 Tests

```bash
npm test   # node:test — normalize/SSL math, store CRUD+persistence, checker & API against a local test server (no internet needed)
```

## 💰 Making money with this

This repo already ships the monetization mechanics (free limits + signed Pro
keys, see the PRO section above). The playbook:

1. **Sell Pro keys** — Gumroad / Lemon Squeezy / Polar product ($19 lifetime or
   $12/year), pre-generated key list for automatic delivery, `UPGRADE_URL` in
   `public/app.js` pointing at checkout. Zero hosting cost for you.
2. **Sell the result, not the tool** — freelancers/agencies pay to watch client
   sites: run SitePulse for them (their sites on your dashboard + the public
   status page + monthly HTML report) as a small monthly service.
3. **Hosted version later** — same engine, server-side multi-user dashboards
   with email alerts built in (the part agencies hate building themselves).
4. **GitHub Sponsors** — keep the free core excellent; sponsors fund it while
   Pro keys cover the rest.

Honest note: publishing the repo earns $0 by itself — the money follows
distribution (Show HN, r/SideProject, freelancer/hosting communities, a short
demo video showing an "SSL expires in 3 days 🚨" save).

## 🤝 Contributing

Issues and PRs welcome. Keep it dependency-light and API-key-free — that's the point.

## 📄 License

MIT — see [LICENSE](LICENSE).
