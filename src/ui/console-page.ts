import { renderPage } from './layout.js';

/**
 * Request console — pick any served operation and fire it at the mock server.
 * The form is generated from the live `GET /__mockr/openapi.json` export: path
 * params, query params and a sample JSON body built from the endpoint's own
 * request schema, so there is no second description of the surface to keep in
 * sync.
 */

const BODY = `
<div class="split">
  <div class="panel">
    <label class="field">
      <span>Operation</span>
      <select data-role="operation"></select>
    </label>

    <div class="row" style="margin-bottom:.5rem">
      <select data-role="method" style="width:7.5rem"></select>
      <input data-role="path" class="mono" placeholder="/api/todos" style="flex:1; min-width:12rem">
    </div>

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
      <button data-role="send" class="primary">Send</button>
      <button data-role="regenerate">Regenerate fields</button>
      <button data-role="curl">Copy as curl</button>
      <span class="right muted" data-role="hint"></span>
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
var doc = null;
var operations = [];
var els = {
  operation: document.querySelector('[data-role="operation"]'),
  method: document.querySelector('[data-role="method"]'),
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
    if (schema.minLength && sample.length < schema.minLength) {
      while (sample.length < schema.minLength) sample += 'x';
    }
    if (schema.maxLength && sample.length > schema.maxLength) sample = sample.slice(0, schema.maxLength);
    if (schema.pattern) sample = 'string';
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

function operationLabel(op) { return op.method + '  ' + op.path; }

function collectOperations(document_) {
  var result = [];
  var paths = document_.paths || {};
  Object.keys(paths).forEach(function (path) {
    Object.keys(paths[path]).forEach(function (verb) {
      result.push({ path: path, method: verb.toUpperCase(), op: paths[path][verb] });
    });
  });
  result.sort(function (a, b) { return a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path); });
  return result;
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
  html += queryParams.map(function (p) {
    return queryRow(p.name, String(sampleFrom(p.schema || {})), p.required);
  }).join('');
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

function selectOperation(index, keepPath) {
  var op = operations[index];
  if (!op) return;
  if (!keepPath) {
    els.path.value = op.path;
    els.method.value = op.method;
  }
  els.params.innerHTML = paramInputs(op);
  var schema = op.op && op.op.requestBody && op.op.requestBody.content &&
    op.op.requestBody.content['application/json'] && op.op.requestBody.content['application/json'].schema;
  var wantsBody = !!BODY_METHODS[els.method.value];
  els.bodyField.hidden = !wantsBody;
  els.body.value = wantsBody ? mockr.pretty(sampleFrom(schema || { type: 'object' })) : '';
  els.hint.textContent = schema ? 'Body generated from the endpoint schema' : '';
}

function currentRequest() {
  var path = els.path.value;
  els.params.querySelectorAll('[data-param="path"]').forEach(function (input) {
    path = path.split('{' + input.getAttribute('data-name') + '}').join(encodeURIComponent(input.value));
    path = path.split(':' + input.getAttribute('data-name')).join(encodeURIComponent(input.value));
  });

  var search = [];
  var rows = els.params.querySelectorAll('[data-role="query-rows"] > .row');
  rows.forEach(function (row) {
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

  var method = els.method.value;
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
  els.history.innerHTML = '<table><colgroup><col style="width:4.5rem"><col><col style="width:3.5rem"></colgroup><tbody>' + items.map(function (item, index) {
    return '<tr data-clickable data-index="' + index + '">' +
      '<td><span class="' + mockr.verbClass(item.method) + '">' + item.method + '</span></td>' +
      '<td class="mono">' + mockr.esc(item.path) + '</td>' +
      '<td class="' + mockr.statusClass(item.status) + '">' + item.status + '</td></tr>';
  }).join('') + '</tbody></table>';

  els.history.querySelectorAll('tr[data-index]').forEach(function (row) {
    row.addEventListener('click', function () {
      var item = readHistory()[Number(row.getAttribute('data-index'))];
      if (!item) return;
      els.method.value = item.method;
      els.path.value = item.path;
      els.headers.value = item.headers || els.headers.value;
      els.bodyField.hidden = !BODY_METHODS[item.method];
      els.body.value = item.body || '';
      els.params.innerHTML = '';
    });
  });
}

async function load() {
  els.method.innerHTML = METHODS.map(function (m) { return '<option>' + m + '</option>'; }).join('');
  els.headers.value = 'Content-Type: application/json';

  doc = await mockr.api('/__mockr/openapi.json');
  operations = collectOperations(doc);
  els.operation.innerHTML = operations.length
    ? operations.map(function (op, index) { return '<option value="' + index + '">' + mockr.esc(operationLabel(op)) + '</option>'; }).join('')
    : '<option value="">No documented operations — type a path below</option>';

  var params = new URLSearchParams(location.search);
  var wantedPath = params.get('path');
  var wantedMethod = (params.get('method') || 'GET').toUpperCase();
  var startIndex = 0;
  if (wantedPath) {
    var openApiPath = wantedPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    operations.forEach(function (op, index) {
      if (op.path === openApiPath && op.method === wantedMethod) startIndex = index;
    });
  }
  if (operations.length) {
    els.operation.value = String(startIndex);
    selectOperation(startIndex);
  } else if (wantedPath) {
    els.path.value = wantedPath;
    els.method.value = wantedMethod;
  }
  renderHistory();
}

els.operation.addEventListener('change', function () { selectOperation(Number(els.operation.value)); });
els.method.addEventListener('change', function () {
  els.bodyField.hidden = !BODY_METHODS[els.method.value];
});
document.querySelector('[data-role="regenerate"]').addEventListener('click', function () {
  selectOperation(Number(els.operation.value));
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
