import { renderPage } from './layout.js';

/**
 * Routes page — the live endpoint registry with per-endpoint controls: enable /
 * disable, delay, fault injection, store editing, and a jump into the console.
 * Everything is read from `GET /__mockr/endpoints` and written back through the
 * same control APIs a test would call, so the page never holds its own copy of
 * server state.
 */

const BODY = `
<div class="panel">
  <div class="row spread">
    <input data-role="route-search" type="search" placeholder="Filter routes — url, group or verb  (press /)" style="max-width: 26rem;">
    <div class="row">
      <label class="inline-field"><input data-role="only-enabled" type="checkbox" style="width:auto"> <span class="muted">enabled only</span></label>
      <button data-role="refresh">Refresh</button>
      <button data-role="enable-all">Enable all</button>
      <button data-role="disable-all" class="danger">Disable all</button>
    </div>
  </div>
</div>

<div data-role="route-list" class="grid" style="margin-top:.75rem"></div>

<div class="panel" data-role="editor" hidden style="margin-top:.75rem">
  <div class="row spread">
    <h3 data-role="editor-title" style="margin:0"></h3>
    <div class="row">
      <button data-role="editor-save" class="primary">Save store</button>
      <button data-role="editor-close">Close</button>
    </div>
  </div>
  <p class="muted" data-role="editor-hint"></p>
  <textarea data-role="editor-body" spellcheck="false"></textarea>
</div>
`;

const SCRIPT = `
var state = { endpoints: [], filter: '', onlyEnabled: false, editing: null };
var list = document.querySelector('[data-role="route-list"]');
var search = document.querySelector('[data-role="route-search"]');
var editor = document.querySelector('[data-role="editor"]');

function enc(url) { return encodeURIComponent(url); }

function tryHref(ep) {
  return '/__mockr/ui/console?path=' + encodeURIComponent(ep.url) + '&method=' + encodeURIComponent(ep.verbs[0] || 'GET');
}

/** ':param' filled in so the link is followable, same rule as the old index. */
function followable(url) { return url.replace(/:([A-Za-z0-9_]+)/g, '$1').replace(/\\*+/g, '_'); }

function delayValue(ep) {
  if (ep.delay === null || ep.delay === undefined) return '';
  if (typeof ep.delay === 'number') return String(ep.delay);
  return ep.delay.min + '-' + ep.delay.max;
}

/** '250' or '100-400' → a delay value the control API accepts. */
function parseDelay(text) {
  var raw = (text || '').trim();
  if (raw === '') return null;
  var range = raw.match(/^(\\d+)\\s*[-–]\\s*(\\d+)$/);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  if (/^\\d+$/.test(raw)) return Number(raw);
  throw new Error('Delay must be "250" or "100-400"');
}

function matches(ep) {
  if (state.onlyEnabled && !ep.enabled) return false;
  if (!state.filter) return true;
  var needle = state.filter.toLowerCase();
  return (ep.url + ' ' + ep.group + ' ' + ep.verbs.join(' ') + ' ' + ep.type).toLowerCase().indexOf(needle) !== -1;
}

function rowHtml(ep) {
  var verbs = ep.verbs.map(function (v) { return '<span class="' + mockr.verbClass(v) + '">' + mockr.esc(v) + '</span>'; }).join(' ');
  var count = ep.itemCount === null ? '' : '<span class="badge">' + ep.itemCount + ' items</span>';
  var fault = ep.fault ? '<span class="badge warn">fault ' + Math.round(ep.fault.rate * 100) + '% → ' + (ep.fault.status || 500) + '</span>' : '';
  return '' +
    '<tr data-url="' + mockr.esc(ep.url) + '">' +
      '<td style="white-space:nowrap">' + verbs + '</td>' +
      '<td><a href="' + mockr.esc(followable(ep.url)) + '" target="_blank" class="mono">' + mockr.esc(ep.url) + '</a> ' +
        '<span class="badge">' + mockr.esc(ep.type) + '</span> ' + count + ' ' + fault + '</td>' +
      '<td><input data-role="delay" value="' + mockr.esc(delayValue(ep)) + '" placeholder="off" style="width:6.5rem" title="Fixed ms (250) or a jitter window (100-400)"></td>' +
      '<td><select data-role="fault" style="width:8.5rem">' +
        faultOption(ep, '', 'no fault') +
        faultOption(ep, '500', 'always 500') +
        faultOption(ep, '503', 'always 503') +
        faultOption(ep, '429', 'always 429') +
        faultOption(ep, 'flaky', 'flaky 30% 500') +
      '</select></td>' +
      '<td style="white-space:nowrap">' +
        '<button data-role="toggle">' + (ep.enabled ? 'Disable' : 'Enable') + '</button> ' +
        (ep.type === 'data' || ep.type === 'static' ? '<button data-role="edit">Data</button> ' : '') +
        '<a class="btn" href="' + tryHref(ep) + '">Try</a>' +
      '</td>' +
    '</tr>';
}

function faultOption(ep, value, label) {
  var current = '';
  if (ep.fault) current = ep.fault.rate === 1 ? String(ep.fault.status || 500) : 'flaky';
  var selected = current === value ? ' selected' : '';
  return '<option value="' + value + '"' + selected + '>' + label + '</option>';
}

function render() {
  var visible = state.endpoints.filter(matches);
  if (!visible.length) {
    list.innerHTML = '<div class="panel empty">No routes match.</div>';
    return;
  }
  var groups = {};
  visible.forEach(function (ep) { (groups[ep.group] = groups[ep.group] || []).push(ep); });
  list.innerHTML = Object.keys(groups).map(function (group) {
    var rows = groups[group].map(rowHtml).join('');
    var disabled = groups[group].filter(function (ep) { return !ep.enabled; }).length;
    return '<div class="panel"><details open><summary>' + mockr.esc(group) +
      ' <span class="muted">(' + groups[group].length + (disabled ? ', ' + disabled + ' disabled' : '') + ')</span></summary>' +
      '<table><colgroup><col style="width:13rem"><col><col style="width:7.5rem"><col style="width:9.5rem"><col style="width:14rem"></colgroup>' +
      '<thead><tr><th>Verbs</th><th>Route</th><th>Delay</th><th>Fault</th><th></th></tr></thead><tbody>' +
      rows + '</tbody></table></details></div>';
  }).join('');
}

async function load() {
  state.endpoints = (await mockr.api('/__mockr/endpoints')).filter(function (ep) { return ep.url.indexOf('/__mockr') !== 0; });
  render();
}

function endpointOf(target) {
  var row = target.closest('tr');
  if (!row) return null;
  var url = row.getAttribute('data-url');
  return state.endpoints.filter(function (ep) { return ep.url === url; })[0] || null;
}

list.addEventListener('click', async function (event) {
  var button = event.target.closest('button, a.btn');
  if (!button) return;
  var ep = endpointOf(event.target);
  if (!ep) return;
  var role = button.getAttribute('data-role');

  if (role === 'toggle') {
    await mockr.api('/__mockr/endpoints/toggle', {
      method: 'POST',
      body: JSON.stringify({ url: ep.url, enabled: !ep.enabled }),
    });
    mockr.toast((ep.enabled ? 'Disabled ' : 'Enabled ') + ep.url, 'ok');
    await load();
  }

  if (role === 'edit') openEditor(ep);
});

list.addEventListener('change', async function (event) {
  var ep = endpointOf(event.target);
  if (!ep) return;
  var role = event.target.getAttribute('data-role');

  if (role === 'delay') {
    var value;
    try { value = parseDelay(event.target.value); }
    catch (err) { mockr.toast(err.message, 'error'); return; }
    await mockr.api('/__mockr/endpoints/' + enc(ep.url) + '/delay', {
      method: value === null ? 'DELETE' : 'PUT',
      body: value === null ? undefined : JSON.stringify({ value: value }),
    });
    mockr.toast('Delay ' + (value === null ? 'cleared' : 'set') + ' on ' + ep.url, 'ok');
    await load();
  }

  if (role === 'fault') {
    var choice = event.target.value;
    if (choice === '') {
      await mockr.api('/__mockr/endpoints/' + enc(ep.url) + '/fault', { method: 'DELETE' });
    } else {
      var fault = choice === 'flaky' ? { rate: 0.3, status: 500 } : { rate: 1, status: Number(choice) };
      await mockr.api('/__mockr/endpoints/' + enc(ep.url) + '/fault', { method: 'PUT', body: JSON.stringify(fault) });
    }
    mockr.toast('Fault updated on ' + ep.url, 'ok');
    await load();
  }
});

async function openEditor(ep) {
  var store = await mockr.api('/__mockr/endpoints/' + enc(ep.url) + '/data');
  state.editing = ep.url;
  editor.hidden = false;
  editor.querySelector('[data-role="editor-title"]').textContent = 'Store — ' + ep.url;
  editor.querySelector('[data-role="editor-hint"]').textContent =
    store.kind === 'list' ? 'List store — edit the JSON array served by this endpoint.'
      : store.kind === 'record' ? 'Record store — edit the JSON object served by this endpoint.'
      : store.kind === 'partitioned' ? 'Partitioned store — read-only here, one store per resolved path params.'
      : 'Static body — edit the JSON served by this endpoint.';
  editor.querySelector('[data-role="editor-save"]').disabled = store.kind === 'partitioned';
  editor.querySelector('[data-role="editor-body"]').value = mockr.pretty(store.data);
  editor.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

editor.querySelector('[data-role="editor-close"]').addEventListener('click', function () {
  editor.hidden = true;
  state.editing = null;
});

editor.querySelector('[data-role="editor-save"]').addEventListener('click', async function () {
  if (!state.editing) return;
  var text = editor.querySelector('[data-role="editor-body"]').value;
  var data;
  try { data = JSON.parse(text); }
  catch (err) { mockr.toast('Invalid JSON: ' + err.message, 'error'); return; }
  await mockr.api('/__mockr/endpoints/' + enc(state.editing) + '/data', { method: 'PUT', body: JSON.stringify({ data: data }) });
  mockr.toast('Store saved', 'ok');
  await load();
});

search.addEventListener('input', function () { state.filter = search.value; render(); });
document.querySelector('[data-role="only-enabled"]').addEventListener('change', function (event) {
  state.onlyEnabled = event.target.checked;
  render();
});
document.querySelector('[data-role="refresh"]').addEventListener('click', load);

document.querySelector('[data-role="enable-all"]').addEventListener('click', async function () {
  for (var i = 0; i < state.endpoints.length; i++) {
    await mockr.api('/__mockr/endpoints/toggle', { method: 'POST', body: JSON.stringify({ url: state.endpoints[i].url, enabled: true }) });
  }
  mockr.toast('All routes enabled', 'ok');
  await load();
});
document.querySelector('[data-role="disable-all"]').addEventListener('click', async function () {
  for (var i = 0; i < state.endpoints.length; i++) {
    await mockr.api('/__mockr/endpoints/toggle', { method: 'POST', body: JSON.stringify({ url: state.endpoints[i].url, enabled: false }) });
  }
  mockr.toast('All routes disabled — everything proxies upstream', 'ok');
  await load();
});

document.addEventListener('keydown', function (event) {
  if (event.key === '/' && document.activeElement !== search) { event.preventDefault(); search.focus(); }
});

load();
`;

export function renderRoutesPage(): string {
  return renderPage({
    active: 'routes',
    title: 'Routes',
    subtitle: 'Every registered endpoint, with the switches that change how it responds right now.',
    body: BODY,
    script: SCRIPT,
  });
}
