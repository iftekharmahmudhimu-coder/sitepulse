/** CSV export + bulk-import parsing, shared by the CLI and the API. */

function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function sitesToCsv(sites) {
  const header = [
    'name', 'url', 'up', 'statusCode', 'latencyMs',
    'sslExpires', 'sslDaysLeft', 'domainExpires', 'domainDaysLeft', 'lastChecked',
  ];
  const rows = sites.map((s) => {
    const c = s.lastCheck;
    return [
      s.name, s.url,
      c ? c.up : '',
      c?.statusCode ?? '',
      c?.latencyMs ?? '',
      c?.ssl?.validTo ?? '',
      c?.ssl?.daysLeft ?? '',
      c?.domain?.expiresAt ?? '',
      c?.domain?.daysLeft ?? '',
      c?.checkedAt ?? '',
    ].map(csvCell).join(',');
  });
  return [header.join(','), ...rows].join('\n') + '\n';
}

/**
 * Accept pasted/imported text in many shapes:
 * one URL per line, comma/space separated, CSV (first column), or a JSON array.
 * Returns de-duplicated URL strings.
 */
export function parseImportText(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => (typeof item === 'string' ? item : item?.url))
          .filter(Boolean);
      }
    } catch { /* fall through to line parsing */ }
  }
  const urls = [];
  for (const line of raw.split(/\r?\n/)) {
    const firstCell = line.split(',')[0].trim();
    const token = firstCell.split(/\s+/)[0].trim();
    if (token && !token.startsWith('#') && token.toLowerCase() !== 'url' && token.toLowerCase() !== 'name') {
      urls.push(token);
    }
  }
  return [...new Set(urls)];
}
