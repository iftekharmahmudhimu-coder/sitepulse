/* Public status page — reads ?token=…, shows names + up/down only. */
(function () {
  var token = new URLSearchParams(location.search).get('token');
  var list = document.getElementById('list');
  var gen = document.getElementById('generated');

  function fail(msg) {
    list.innerHTML = '<div class="err">⚠️ ' + msg + '</div>';
    gen.textContent = '';
  }
  if (!token) return fail('Missing status link token. Ask the site owner for the full link.');

  fetch('/api/public/' + encodeURIComponent(token))
    .then(function (r) { if (!r.ok) throw new Error('This status page link is invalid or has been turned off.'); return r.json(); })
    .then(function (data) {
      gen.textContent = 'Last updated: ' + new Date(data.generatedAt).toLocaleString();
      if (!data.sites.length) { list.innerHTML = '<div class="row">No websites are being monitored right now.</div>'; return; }
      list.innerHTML = data.sites.map(function (s) {
        var state = s.up === null ? '<span class="unknown">Not checked yet</span>'
          : s.up ? '<span class="up">🟢 Online</span>' : '<span class="down">🔴 Offline</span>';
        var ssl = s.sslDaysLeft === null ? '' : ' · SSL ' + (s.sslDaysLeft < 0 ? 'EXPIRED' : s.sslDaysLeft + 'd left');
        var ms = s.latencyMs === null ? '' : ' · ' + s.latencyMs + 'ms';
        return '<div class="row"><div><div class="name">' + escapeHtml(s.name) + '</div>' +
          '<div class="meta">Checked ' + (s.checkedAt ? new Date(s.checkedAt).toLocaleString() : 'never') + ms + ssl + '</div></div>' +
          '<div>' + state + '</div></div>';
      }).join('');
    })
    .catch(function (e) { fail(e.message); });

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
})();
