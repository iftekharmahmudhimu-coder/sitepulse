# 💓 SitePulse — Product overview & screenshots

**Know before your website goes down, and before its SSL certificate expires.**

SitePulse is a local-first website + SSL expiry monitor for freelancers, agencies, shop owners, bloggers and developers. Type a website address once — SitePulse watches whether it's online and shows a clear countdown to its SSL and domain expiry. No account, no API key, no database: everything runs on your own computer.

👉 Full installation and usage guide: [README](../README.md)

---

## 📸 Screenshots

### Dashboard — every site at a glance

![SitePulse dashboard with site cards showing online status and SSL countdowns](screenshots/01-dashboard-overview.png)

*Online pill, response time, HTTP code, domain expiry — and an amber SSL card the moment a certificate enters your warning window, long before it actually expires.*

### Add a website — made for normal users

![Add website form: address, optional name, check interval and SSL warning days](screenshots/02-add-site-form.png)

*Just type `yourwebsite.com` (`https://` is added automatically), pick how often to check, and click Start monitoring. Bulk-add many sites at once by pasting one per line.*

### Developer CLI

![Terminal showing sitepulse list and sitepulse check output](screenshots/04-cli-terminal.png)

*The same checks from the terminal, with CI-friendly exit codes — `sitepulse check` exits non-zero if a site is down or its certificate has expired.*

### SitePulse PRO

![PRO panel with license activation, pricing, alert channels and feature list](screenshots/03-pro-panel.png)

*PRO upgrades monitoring with email/Telegram alerts, uptime analytics, client reports and a public status page.*

---

## ✨ What it checks

- **Online/offline** + HTTP status code and response time
- **SSL certificate** — expiry date, days left, issuer
- **Domain (registrar) expiry** — via the public RDAP service
- **DNS** — resolved addresses
- **History chart** — response-time sparkline per site

## 🆓 Free vs ⭐ PRO

| Feature | Free | PRO |
|---|---|---|
| Websites | 5 | **Unlimited** |
| Check interval | ≥ 60 min | **1 minute** |
| History per site | 100 checks | **5,000 checks** |
| Alerts | Dashboard + per-site webhook | **Email + Telegram + daily digest** |
| Uptime analytics & client reports | — | **Included** |
| Public status page | — | **Included** |

PRO plans shown in the app: **Lifetime $19** (one-time) and **Yearly $12**.

## 🚀 How to get started

1. Install Node.js 18+ and run SitePulse (see the [README](../README.md))
2. Add your first website in the dashboard — it checks immediately, then on schedule
3. **PRO buyers:** paste your `SP1.…` key into the ⭐ PRO panel (or run `sitepulse license activate <KEY>`) — activation is instant and offline

## ⚙️ Also included: GitHub Action

`SitePulse Monitor` checks your sites in CI and fails the build when a site is down or its certificate is about to expire — see the [GitHub Action section in the README](../README.md#-github-action-ci).

## ❓ FAQ

**Does it need an API key or an account?**
No. Checks run locally; the only network traffic is to the websites you monitor plus one public RDAP lookup per domain.

**Which systems does it run on?**
Anywhere Node.js 18+ runs (Windows, macOS, Linux), including small always-on servers.

**Where is my data stored?**
On your machine, in `data/sites.json` (configurable). Nothing is uploaded anywhere.

**What happens when a yearly PRO key expires?**
The app returns to the free limits; your sites and history stay intact. Activate a new key anytime to restore PRO.

**Lost your PRO key?**
Contact support via the project's GitHub issues with your purchase email and a replacement key will be issued.

## 💬 Support

Issues and questions: https://github.com/iftekharmahmudhimu-coder/sitepulse/issues
