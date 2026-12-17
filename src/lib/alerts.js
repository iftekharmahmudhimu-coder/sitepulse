import nodemailer from 'nodemailer';

/**
 * Pro alert channels. Everything uses the *user's own* credentials —
 * their own Telegram bot or their own SMTP server — so SitePulse needs
 * no paid API of its own and alerts never pass through us.
 * Every sender is best-effort: failures are reported, never thrown.
 */

export async function sendTelegramAlert({ botToken, chatId }, text) {
  if (!botToken || !chatId) throw new Error('Telegram bot token / chat ID not configured.');
  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(`Telegram rejected the message: ${data.description || res.status}`);
  }
  return true;
}

function smtpTransport({ host, port, user, pass, secure }) {
  return nodemailer.createTransport({
    host, port,
    secure: secure ?? (Number(port) === 465),
    auth: user ? { user, pass } : undefined,
  });
}

export async function sendEmailAlert(emailCfg, { subject, text, html }) {
  if (!emailCfg?.host || !emailCfg?.to) throw new Error('Email SMTP host / recipient not configured.');
  const from = emailCfg.from || emailCfg.user || 'SitePulse <no-reply@localhost>';
  const info = await smtpTransport(emailCfg).sendMail({ from, to: emailCfg.to, subject, text, html });
  return info.messageId;
}

/**
 * Send one alert message to every enabled Pro channel.
 * Returns [{ channel, ok, error? }] and never throws.
 */
export async function dispatchAlerts(settings, { subject, text, html }) {
  const results = [];
  const alerts = settings?.alerts || {};

  if (alerts.telegram?.enabled) {
    try {
      await sendTelegramAlert(alerts.telegram, `💓 SitePulse\n${text}`);
      results.push({ channel: 'telegram', ok: true });
    } catch (err) {
      results.push({ channel: 'telegram', ok: false, error: err.message });
    }
  }

  if (alerts.email?.enabled) {
    try {
      await sendEmailAlert(alerts.email, { subject, text, html });
      results.push({ channel: 'email', ok: true });
    } catch (err) {
      results.push({ channel: 'email', ok: false, error: err.message });
    }
  }

  return results;
}

/** Is digest time reached? (local time "HH:MM", not yet sent today) */
export function shouldSendDigest({ digest, isPro }, now = new Date()) {
  if (!isPro || !digest?.enabled) return false;
  const [h, m] = String(digest.time || '09:00').split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return false;
  if (now.getHours() < h || (now.getHours() === h && now.getMinutes() < m)) return false;
  if (digest.lastSentAt) {
    const last = new Date(digest.lastSentAt);
    if (last.getFullYear() === now.getFullYear() && last.getMonth() === now.getMonth() && last.getDate() === now.getDate()) {
      return false;
    }
  }
  return true;
}
