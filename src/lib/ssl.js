import tls from 'node:tls';

/** Whole days from `now` until `validTo` ( negative once expired ). Pure, testable. */
export function daysUntilExpiry(validTo, now = new Date()) {
  return Math.floor((new Date(validTo).getTime() - now.getTime()) / 86_400_000);
}

function issuerOrg(issuer) {
  if (!issuer) return null;
  if (issuer.O) return Array.isArray(issuer.O) ? issuer.O.join(', ') : issuer.O;
  if (issuer.CN) return issuer.CN;
  return null;
}

/**
 * Fetch the TLS certificate for a host. Never rejects:
 * resolves null when the host has no TLS / is unreachable,
 * so one bad site never breaks a whole monitoring run.
 */
export function getCertificate(host, { port = 443, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch { /* already closed */ }
      resolve(value);
    };
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs },
      () => {
        try {
          const cert = socket.getPeerCertificate(true);
          if (!cert || !cert.valid_to) return finish(null);
          finish({
            subject: cert.subject?.CN || host,
            issuer: issuerOrg(cert.issuer),
            validFrom: cert.valid_from ? new Date(cert.valid_from).toISOString() : null,
            validTo: new Date(cert.valid_to).toISOString(),
            daysLeft: daysUntilExpiry(cert.valid_to),
            authorized: socket.authorized,
            authorizationError: socket.authorizationError || null,
            fingerprint256: cert.fingerprint256 || null,
            selfSigned: Boolean(cert.issuer && cert.subject &&
              cert.issuer.CN && cert.issuer.CN === cert.subject.CN &&
              cert.issuer.O === cert.subject.O),
          });
        } catch {
          finish(null);
        }
      },
    );
    socket.on('timeout', () => finish(null));
    socket.on('error', () => finish(null));
  });
}

/**
 * Classify SSL urgency: ok | warning | critical | expired | unknown
 */
export function sslStatus(daysLeft, alertDays = 30) {
  if (daysLeft === null || daysLeft === undefined) return 'unknown';
  if (daysLeft < 0) return 'expired';
  if (daysLeft <= Math.min(7, alertDays)) return 'critical';
  if (daysLeft <= alertDays) return 'warning';
  return 'ok';
}
