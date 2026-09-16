import { renderPage } from './layout.js';

/**
 * Request console — pick any served operation and fire it at the mock server.
 * The form is generated from the live `GET /__mockr/openapi.json` export: path
 * params, query params and a sample JSON body built from the endpoint's own
 * request schema, so there is no second description of the surface to keep in
 * sync.
 *
 * The operation picker is a filtered list rather than a `<select>`: a mock
 * server routinely serves dozens of operations, and a native dropdown gives no
 * search, no verb colour, and truncates long paths.
 */

const BODY = `
<div class="split">
  <div class="panel">
    <div data-role="operation">
      <label class="field">
        <span>Operation <span class="muted" data-role="operation-count"></span></span>
        <input data-role="operation-search" type="search" placeholder="Filter operations — path or verb  (press /)" autocomplete="off">
      </label>
      <div class="row" data-role="group-filter" style="margin:-.2rem 0 .5rem"></div>
      <div class="picker" data-role="operation-list"></div>
    </div>

    <div class="row" style="margin:.7rem 0 .5rem">
      <div class="segmented" data-role="method-picker"></div>
      <span class="right muted" data-role="hint"></span>
    </div>
    <input data-role="path" class="mono" placeholder="/api/todos" style="margin-bottom:.6rem">

    <div data-role="params"></div>

    <label class="field">
      <span>Headers — one <code>Name: value</code> per line</span>
      <textarea data-role="headers" spellcheck="false" style="min-height:4.5rem"></textarea>
    </label>

    <label class="field" data-role="body-field">
      <span>Body <span class="muted">(generated from the endpoint schema — edit freely)</span></span>
      <textarea data-role="body" spellcheck="false"></textarea>
    </label>

    <div class="row">
      <button data-role="send" class="primary">Send <span class="muted" style="font-size:11px">⌘↵</span></button>
      <button data-role="regenerate">Regenerate fields</button>
      <button data-role="curl">Copy as curl</button>
    </div>
  </div>

  <div class="grid">
    <div class="panel">
      <div class="row spread">
        <h3 style="margin:0">Response</h3>
        <span data-role="meta" class="muted mono"></span>
      </div>
      <div data-role="response" class="empty">Nothing sent yet.</div>
    </div>
    <div class="panel">
      <div class="row spread">
        <h3 style="margin:0">History</h3>
        <button data-role="clear-history">Clear</button>
      </div>
      <div data-role="history" class="empty">No requests yet.</div>
    </div>
  </div>
</div>
`;

const SCRIPT = `
var operations = [];
var visible = [];
var selectedIndex = -1;
var activeIndex = 0;
var method = 'GET';
var group = '';
var els = {
  search: document.querySelector('[data-role="operation-search"]'),
  list: document.querySelector('[data-role="operation-list"]'),
  groups: document.querySelector('[data-role="group-filter"]'),
  count: document.querySelector('[data-role="operation-count"]'),
  methods: document.querySelector('[data-role="method-picker"]'),
  path: document.querySelector('[data-role="path"]'),
  params: document.querySelector('[data-role="params"]'),
  headers: document.querySelector('[data-role="headers"]'),
  body: document.querySelector('[data-role="body"]'),
  bodyField: document.querySelector('[data-role="body-field"]'),
  response: document.querySelector('[data-role="response"]'),
  meta: document.querySelector('[data-role="meta"]'),
  history: document.querySelector('[data-role="history"]'),
  hint: document.querySelector('[data-role="hint"]')
};
var METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
var BODY_METHODS = { POST: 1, PUT: 1, PATCH: 1 };
var HISTORY_KEY = 'mockr.console.history';

/** Grows a textarea to fit its content, capped so the form stays scrollable. */
function autosize(area) {
  // The stylesheet's min-height is only a starting size — drop it so a short
  // body sits in a short box rather than a half-empty one.
  area.style.minHeight = '0px';
  area.style.height = 'auto';
  var lineHeight = 18;
  area.style.height = Math.max(lineHeight * 2, Math.min(area.scrollHeight + 2, Math.round(window.innerHeight * 0.6))) + 'px';
}

/** JSON Schema → a plausible sample value, so the body field starts filled. */
function sampleFrom(schema, depth) {
  depth = depth || 0;
  if (!schema || typeof schema !== 'object' || depth > 6) return {};
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  var composed = schema.anyOf || schema.oneOf || schema.allOf;
  if (Array.isArray(composed) && composed.length) return sampleFrom(composed[0], depth + 1);

  var type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'array') return [sampleFrom(schema.items || {}, depth + 1)];
  if (type === 'string') {
    if (schema.format === 'date-time') return new Date().toISOString();
    if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
    if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
    if (schema.format === 'email') return 'user@example.com';
    if (schema.format === 'uri') return 'https://example.com';
    // Respect length bounds so a generated sample passes the endpoint's own
    // validation instead of bouncing off it on the first send.
    var sample = 'string';
    if (schema.minLength) { while (sample.length < schema.minLength) sample += 'x'; }
    if (schema.maxLength && sample.length > schema.maxLength) sample = sample.slice(0, schema.maxLength);
    return sample;
  }
  if (type === 'integer' || type === 'number') {
    var num = type === 'integer' ? 1 : 1.5;
    if (typeof schema.minimum === 'number' && num < schema.minimum) num = schema.minimum;
    if (typeof schema.maximum === 'number' && num > schema.maximum) num = schema.maximum;
    return num;
  }
  if (type === 'boolean') return true;
  if (type === 'null') return null;

  var out = {};
  var props = schema.properties || {};
  Object.keys(props).forEach(function (key) { out[key] = sampleFrom(props[key], depth + 1); });
  return out;
}

/**
 * Domain of an operation. The export tags every operation with the group mockr
 * derived from its URL, so the picker groups exactly the way the Routes page
 * and the scenario pins do.
 */
function groupOf(op) {
  return (op.op && op.op.tags && op.op.tags[0]) || 'ungrouped';
}

function renderGroups() {
  var counts = {};
  operations.forEach(function (op) {
    var name = groupOf(op);
    counts[name] = (counts[name] || 0) + 1;
  });
  var names = Object.keys(counts).sort();
  if (names.length < 2) { els.groups.innerHTML = ''; return; }

  els.groups.innerHTML = '<span class="muted" style="font-size:12px">Group</span>' +
    '<div class="segmented">' +
    ['', ...names].map(function (name) {
      var label = name === '' ? 'all (' + operations.length + ')' : name + ' (' + counts[name] + ')';
      return '<button type="button" data-group="' + mockr.esc(name) + '"' +
        (name === group ? ' class="active"' : '') + '>' + mockr.esc(label) + '</button>';
    }).join('') +
    '</div>';
}

function collectOperations(doc) {
  var result = [];
  var paths = doc.paths || {};
  Object.keys(paths).forEach(function (path) {
    Object.keys(paths[path]).forEach(function (verb) {
      result.push({ path: path, method: verb.toUpperCase(), op: paths[path][verb] });
    });
  });
  result.sort(function (a, b) { return a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path); });
  return result;
}

/* ---- operation picker ------------------------------------------------- */

function renderMethods() {
  els.methods.innerHTML = METHODS.map(function (name) {
    return '<button type="button" data-method="' + name + '"' + (name === method ? ' class="active"' : '') + '>' + name + '</button>';
  }).join('');
}

function setMethod(next) {
  method = next;
  renderMethods();
  els.bodyField.hidden = !BODY_METHODS[method];
}

function renderList() {
  var needle = els.search.value.trim().toLowerCase();
  visible = operations.filter(function (op) {
    if (group && groupOf(op) !== group) return false;
    return !needle || (op.method + ' ' + op.path).toLowerCase().indexOf(needle) !== -1;
  });
  var filtered = needle || group;
  els.count.textContent = '(' + visible.length + (filtered ? ' of ' + operations.length : '') + ')';

  if (!visible.length) {
    els.list.innerHTML = '<div class="empty">No operation matches' + (group ? ' in ' + mockr.esc(group) : '') + ' — type a path below instead.</div>';
    return;
  }
  if (activeIndex >= visible.length) activeIndex = 0;

  els.list.innerHTML = visible.map(function (op, index) {
    var current = operations.indexOf(op) === selectedIndex;
    return '<div class="option' + (index === activeIndex ? ' active' : '') + '" data-index="' + index + '">' +
      '<span class="' + mockr.verbClass(op.method) + '">' + op.method + '</span>' +
      '<span class="mono path">' + mockr.esc(op.path) + '</span>' +
      (current ? '<span class="right badge on">current</span>' : '') +
      '</div>';
  }).join('');

  els.list.querySelectorAll('.option').forEach(function (option) {
    option.addEventListener('click', function () {
      activeIndex = Number(option.getAttribute('data-index'));
      choose(visible[activeIndex]);
    });
  });
}

function choose(op) {
  if (!op) return;
  selectedIndex = operations.indexOf(op);
  els.path.value = op.path;
  setMethod(op.method);
  buildFields(op);
  renderList();
}

function buildFields(op) {
  els.params.innerHTML = paramInputs(op);
  var schema = op.op && op.op.requestBody && op.op.requestBody.content &&
    op.op.requestBody.content['application/json'] && op.op.requestBody.content['application/json'].schema;
  var wantsBody = !!BODY_METHODS[method];
  els.bodyField.hidden = !wantsBody;
  els.body.value = wantsBody ? mockr.pretty(sampleFrom(schema || { type: 'object' })) : '';
  autosize(els.body);
  els.hint.textContent = schema && schema.properties ? 'fields generated from the endpoint schema' : '';
}

function paramInputs(op) {
  var params = (op && op.op && op.op.parameters) || [];
  var pathParams = params.filter(function (p) { return p.in === 'path'; });
  var queryParams = params.filter(function (p) { return p.in === 'query'; });
  // '{id}' segments the export did not describe still need a field.
  var declared = {};
  pathParams.forEach(function (p) { declared[p.name] = true; });
  (op.path.match(/{([^}]+)}/g) || []).forEach(function (raw) {
    var name = raw.slice(1, -1);
    if (!declared[name]) pathParams.push({ name: name, in: 'path', schema: { type: 'string' } });
  });

  var html = '';
  if (pathParams.length) {
    html += '<h3>Path params</h3>';
    html += pathParams.map(function (p) {
      return '<label class="field"><span>' + mockr.esc(p.name) + '</span>' +
        '<input data-param="path" data-name="' + mockr.esc(p.name) + '" value="' + mockr.esc(String(sampleFrom(p.schema || {}))) + '"></label>';
    }).join('');
  }
  html += '<h3>Query params</h3>';
  html += '<div data-role="query-rows">';
  html += queryParams.map(function (p) { return queryRow(p.name, String(sampleFrom(p.schema || {})), p.required); }).join('');
  html += queryRow('', '', false);
  html += '</div>';
  return html;
}

function queryRow(name, value, required) {
  return '<div class="row" style="margin-bottom:.35rem">' +
    '<input data-param="query-name" placeholder="name" value="' + mockr.esc(name) + '" style="flex:1">' +
    '<input data-param="query-value" placeholder="value" value="' + mockr.esc(value) + '" style="flex:1">' +
    (required ? '<span class="badge warn">required</span>' : '') +
    '</div>';
}

/* ---- sending ----------------------------------------------------------- */

function currentRequest() {
  var path = els.path.value;
  els.params.querySelectorAll('[data-param="path"]').forEach(function (input) {
    path = path.split('{' + input.getAttribute('data-name') + '}').join(encodeURIComponent(input.value));
    path = path.split(':' + input.getAttribute('data-name')).join(encodeURIComponent(input.value));
  });

  var search = [];
  els.params.querySelectorAll('[data-role="query-rows"] > .row').forEach(function (row) {
    var name = row.querySelector('[data-param="query-name"]').value.trim();
    var value = row.querySelector('[data-param="query-value"]').value;
    if (name) search.push(encodeURIComponent(name) + '=' + encodeURIComponent(value));
  });
  if (search.length) path += (path.indexOf('?') === -1 ? '?' : '&') + search.join('&');

  var headers = {};
  els.headers.value.split('\\n').forEach(function (line) {
    var idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  });

  var body = BODY_METHODS[method] && els.body.value.trim() ? els.body.value : undefined;
  return { method: method, path: path, headers: headers, body: body };
}

function toCurl(request) {
  var parts = ["curl -X " + request.method + " '" + location.origin + request.path + "'"];
  Object.keys(request.headers).forEach(function (name) {
    parts.push("-H '" + name + ': ' + request.headers[name] + "'");
  });
  if (request.body) parts.push("-d '" + request.body.replace(/'/g, "'\\\\''") + "'");
  return parts.join(' \\\\\\n  ');
}

async function send() {
  var request = currentRequest();
  var started = performance.now();
  var res;
  try {
    res = await fetch(request.path, { method: request.method, headers: request.headers, body: request.body });
  } catch (err) {
    mockr.toast('Request failed: ' + err.message, 'error');
    return;
  }
  var elapsed = Math.round(performance.now() - started);
  var text = await res.text();
  var headerRows = [];
  res.headers.forEach(function (value, name) { headerRows.push(name + ': ' + value); });

  els.meta.innerHTML = '<span class="' + mockr.statusClass(res.status) + '">' + res.status + ' ' + mockr.esc(res.statusText) + '</span>' +
    ' · ' + elapsed + 'ms · ' + text.length + ' B';
  els.response.className = '';
  els.response.innerHTML =
    '<div class="row" style="margin:.4rem 0"><button data-role="copy-body">Copy body</button></div>' +
    '<pre class="scrollbox">' + mockr.esc(mockr.pretty(text)) + '</pre>' +
    '<details><summary class="muted">Response headers</summary><pre>' + mockr.esc(headerRows.join('\\n')) + '</pre></details>';
  els.response.querySelector('[data-role="copy-body"]').addEventListener('click', function () { mockr.copy(text); });

  pushHistory({ method: request.method, path: request.path, status: res.status, at: Date.now(), body: request.body, headers: els.headers.value });
}

/* ---- history ----------------------------------------------------------- */

function readHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch (e) { return []; }
}

function pushHistory(entry) {
  var items = readHistory();
  items.unshift(entry);
  items = items.slice(0, 20);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(items)); } catch (e) { /* private mode */ }
  renderHistory();
}

function renderHistory() {
  var items = readHistory();
  if (!items.length) {
    els.history.className = 'empty';
    els.history.textContent = 'No requests yet.';
    return;
  }
  els.history.className = 'scrollbox';
  els.history.innerHTML = '<table><colgroup><col style="width:4.5rem"><col><col style="width:3.5rem"></colgroup><tbody>' +
    items.map(function (item, index) {
      return '<tr data-clickable data-index="' + index + '">' +
        '<td><span class="' + mockr.verbClass(item.method) + '">' + item.method + '</span></td>' +
        '<td class="mono">' + mockr.esc(item.path) + '</td>' +
        '<td class="' + mockr.statusClass(item.status) + '">' + item.status + '</td></tr>';
    }).join('') + '</tbody></table>';

  els.history.querySelectorAll('tr[data-index]').forEach(function (row) {
    row.addEventListener('click', function () {
      var item = readHistory()[Number(row.getAttribute('data-index'))];
      if (!item) return;
      setMethod(item.method);
      els.path.value = item.path;
      els.headers.value = item.headers || els.headers.value;
      els.body.value = item.body || '';
      autosize(els.body);
      els.params.innerHTML = '';
    });
  });
}

/* ---- wiring ------------------------------------------------------------ */

async function load() {
  renderMethods();
  els.headers.value = 'Content-Type: application/json';
  autosize(els.headers);

  var doc = await mockr.api('/__mockr/openapi.json');
  operations = collectOperations(doc);
  renderGroups();

  var params = new URLSearchParams(location.search);
  var wantedPath = params.get('path');
  var wantedMethod = (params.get('method') || 'GET').toUpperCase();
  var start = operations[0];
  if (wantedPath) {
    var openApiPath = wantedPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    operations.forEach(function (op) {
      if (op.path === openApiPath && op.method === wantedMethod) start = op;
    });
  }
  if (start) {
    activeIndex = Math.max(0, operations.indexOf(start));
    choose(start);
  } else {
    renderList();
    if (wantedPath) { els.path.value = wantedPath; setMethod(wantedMethod); }
  }
  renderHistory();
}

els.search.addEventListener('input', function () { activeIndex = 0; renderList(); });
els.search.addEventListener('keydown', function (event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    activeIndex = Math.min(visible.length - 1, Math.max(0, activeIndex + (event.key === 'ArrowDown' ? 1 : -1)));
    renderList();
    var active = els.list.querySelector('.option.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }
  if (event.key === 'Enter') { event.preventDefault(); choose(visible[activeIndex]); }
});

els.groups.addEventListener('click', function (event) {
  var button = event.target.closest('button[data-group]');
  if (!button) return;
  group = button.getAttribute('data-group');
  activeIndex = 0;
  renderGroups();
  renderList();
});

els.body.addEventListener('input', function () { autosize(els.body); });
els.headers.addEventListener('input', function () { autosize(els.headers); });

els.methods.addEventListener('click', function (event) {
  var button = event.target.closest('button[data-method]');
  if (!button) return;
  setMethod(button.getAttribute('data-method'));
});

document.querySelector('[data-role="regenerate"]').addEventListener('click', function () {
  var op = operations[selectedIndex];
  if (op) buildFields(op);
});
document.querySelector('[data-role="send"]').addEventListener('click', send);
document.querySelector('[data-role="curl"]').addEventListener('click', function () { mockr.copy(toCurl(currentRequest())); });
document.querySelector('[data-role="clear-history"]').addEventListener('click', function () {
  try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
  renderHistory();
});

els.params.addEventListener('input', function (event) {
  // Typing in the last empty query row grows another one, spreadsheet style.
  if (event.target.getAttribute('data-param') !== 'query-name') return;
  var rows = els.params.querySelectorAll('[data-role="query-rows"] > .row');
  var last = rows[rows.length - 1];
  if (last && last.querySelector('[data-param="query-name"]').value.trim()) {
    last.insertAdjacentHTML('afterend', queryRow('', '', false));
  }
});

document.addEventListener('keydown', function (event) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); send(); }
  if (event.key === '/' && document.activeElement !== els.search && document.activeElement.tagName !== 'TEXTAREA' && document.activeElement.tagName !== 'INPUT') {
    event.preventDefault();
    els.search.focus();
  }
});

load();
`;

export function renderConsolePage(): string {
  return renderPage({
    active: 'console',
    title: 'Console',
    subtitle: 'Send a request to any served operation. Fields are generated from the live OpenAPI export.',
    body: BODY,
    script: SCRIPT,
  });
}
