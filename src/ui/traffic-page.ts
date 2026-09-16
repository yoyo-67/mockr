import { renderPage } from './layout.js';

/**
 * Traffic page — live view of the request log. Seeds from
 * `GET /__mockr/requests` and then follows `GET /__mockr/requests/stream`
 * (SSE), so a request shows up the moment it is served. Control routes never
 * enter the log, so the page does not echo its own polling.
 */

const BODY = `
<div class="panel">
  <div class="row spread">
    <input data-role="filter" type="search" placeholder="Filter — path, method or status  (press /)" style="max-width:24rem">
    <div class="row" data-role="sources">
      <button data-source="" class="active">all</button>
      <button data-source="mock">mock</button>
      <button data-source="proxy">proxy</button>
      <button data-source="fwd">fwd</button>
      <button data-source="fault">fault</button>
      <button data-source="404">404</button>
    </div>
    <div class="row">
      <span class="badge" data-role="status">connecting…</span>
      <button data-role="pause">Pause</button>
      <button data-role="clear" class="danger">Clear</button>
    </div>
  </div>
</div>

<div class="split wide-left" style="margin-top:.75rem">
  <div class="panel">
    <div data-role="list" class="scrollbox"><div class="empty">Waiting for traffic…</div></div>
  </div>
  <div class="panel">
    <h3>Request detail</h3>
    <div data-role="detail" class="empty">Pick a request.</div>
  </div>
</div>
`;

const SCRIPT = `
var entries = [];
var paused = false;
var filter = '';
var source = '';
var selected = null;
var els = {
  list: document.querySelector('[data-role="list"]'),
  detail: document.querySelector('[data-role="detail"]'),
  status: document.querySelector('[data-role="status"]'),
  filter: document.querySelector('[data-role="filter"]')
};

function matches(entry) {
  if (source && entry.source !== source) return false;
  if (!filter) return true;
  var needle = filter.toLowerCase();
  return (entry.method + ' ' + entry.path + ' ' + entry.query + ' ' + entry.status + ' ' + entry.source).toLowerCase().indexOf(needle) !== -1;
}

function time(ms) {
  var d = new Date(ms);
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function render() {
  var visible = entries.filter(matches);
  if (!visible.length) {
    els.list.innerHTML = '<div class="empty">No requests match.</div>';
    return;
  }
  els.list.innerHTML = '<table>' +
    '<colgroup><col style="width:6.5rem"><col style="width:4.5rem"><col><col style="width:4rem"><col style="width:5rem"><col style="width:7.5rem"></colgroup>' +
    '<thead><tr><th>Time</th><th>Verb</th><th>Path</th><th>Status</th><th>Source</th><th>Took</th></tr></thead><tbody>' +
    visible.map(function (entry) {
      var delay = entry.delayMs === null ? '' : ' <span class="badge warn">+' + entry.delayMs + 'ms</span>';
      return '<tr data-clickable data-id="' + entry.id + '">' +
        '<td class="mono muted">' + time(entry.time) + '</td>' +
        '<td><span class="' + mockr.verbClass(entry.method) + '">' + entry.method + '</span></td>' +
        '<td class="mono">' + mockr.esc(entry.path) + (entry.query ? '<span class="muted">?' + mockr.esc(entry.query) + '</span>' : '') + '</td>' +
        '<td class="' + mockr.statusClass(entry.status) + '">' + entry.status + '</td>' +
        '<td><span class="badge">' + entry.source + '</span></td>' +
        '<td class="mono muted">' + entry.durationMs + 'ms' + delay + '</td>' +
      '</tr>';
    }).join('') + '</tbody></table>';

  els.list.querySelectorAll('tr[data-id]').forEach(function (row) {
    row.addEventListener('click', function () { showDetail(row.getAttribute('data-id')); });
  });
}

function showDetail(id) {
  var entry = entries.filter(function (e) { return e.id === id; })[0];
  if (!entry) return;
  selected = id;
  var consoleHref = '/__mockr/ui/console?path=' + encodeURIComponent(entry.endpoint || entry.path) + '&method=' + entry.method;
  els.detail.className = '';
  els.detail.innerHTML =
    '<div class="row spread"><div><span class="' + mockr.verbClass(entry.method) + '">' + entry.method + '</span> ' +
      '<span class="mono">' + mockr.esc(entry.path) + '</span></div>' +
      '<a class="btn" href="' + consoleHref + '">Open in console</a></div>' +
    '<p class="muted mono">' + entry.status + ' · ' + entry.durationMs + 'ms' +
      (entry.delayMs === null ? '' : ' · delay ' + entry.delayMs + 'ms') +
      ' · ' + entry.source + (entry.endpoint ? ' · ' + mockr.esc(entry.endpoint) : '') + '</p>' +
    (entry.requestBody === undefined || entry.requestBody === null ? '' :
      '<h3>Request body</h3><pre class="scrollbox">' + mockr.esc(mockr.pretty(entry.requestBody)) + '</pre>') +
    '<h3>Response body</h3><pre class="scrollbox">' + mockr.esc(mockr.pretty(entry.responseBody)) + '</pre>';
}

function add(entry) {
  entries.unshift(entry);
  if (entries.length > 500) entries.pop();
  if (!paused) render();
}

async function load() {
  var data = await mockr.api('/__mockr/requests?limit=200');
  entries = data.entries;
  render();
  if (selected) showDetail(selected);
}

function connect() {
  var stream = new EventSource('/__mockr/requests/stream');
  stream.onopen = function () { els.status.textContent = 'live'; els.status.className = 'badge on'; };
  stream.onerror = function () { els.status.textContent = 'reconnecting…'; els.status.className = 'badge off'; };
  stream.onmessage = function (event) {
    try { add(JSON.parse(event.data)); } catch (e) { /* heartbeat */ }
  };
}

els.filter.addEventListener('input', function () { filter = els.filter.value; render(); });
document.querySelector('[data-role="sources"]').addEventListener('click', function (event) {
  var button = event.target.closest('button[data-source]');
  if (!button) return;
  source = button.getAttribute('data-source');
  document.querySelectorAll('[data-source]').forEach(function (b) { b.classList.toggle('active', b === button); });
  render();
});
document.querySelector('[data-role="pause"]').addEventListener('click', function (event) {
  paused = !paused;
  event.target.textContent = paused ? 'Resume' : 'Pause';
  event.target.classList.toggle('active', paused);
  if (!paused) render();
});
document.querySelector('[data-role="clear"]').addEventListener('click', async function () {
  await mockr.api('/__mockr/requests', { method: 'DELETE' });
  entries = [];
  selected = null;
  els.detail.className = 'empty';
  els.detail.textContent = 'Pick a request.';
  render();
});
document.addEventListener('keydown', function (event) {
  if (event.key === '/' && document.activeElement !== els.filter) { event.preventDefault(); els.filter.focus(); }
});

load();
connect();
`;

export function renderTrafficPage(): string {
  return renderPage({
    active: 'traffic',
    title: 'Traffic',
    subtitle: 'Every request mockr served, live. Mock, proxy, forward, injected fault or miss.',
    body: BODY,
    script: SCRIPT,
  });
}
