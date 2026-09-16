import { renderPage } from './layout.js';

/**
 * Settings page — the server-wide switches: global delay, global fault
 * injection, the proxy target, and the two destructive-ish buttons (reset the
 * server, clear the request log). Every control maps one-to-one onto a runtime
 * control route, so anything done here can be scripted from a test.
 */

const BODY = `
<div class="split">
  <div class="panel" data-role="global-delay">
    <h3>Global delay</h3>
    <p class="muted">Applies to every request that has no per-route delay — proxied and unmatched ones too. A route-level delay always wins.</p>
    <div class="row">
      <select data-role="delay-mode" style="width:9rem">
        <option value="off">off</option>
        <option value="fixed">fixed</option>
        <option value="jitter">jitter</option>
      </select>
      <label class="inline-field" data-role="delay-fixed-field"><span class="muted">ms</span><input data-role="delay-fixed" type="number" min="0" value="300"></label>
      <label class="inline-field" data-role="delay-min-field"><span class="muted">min</span><input data-role="delay-min" type="number" min="0" value="100"></label>
      <label class="inline-field" data-role="delay-max-field"><span class="muted">max</span><input data-role="delay-max" type="number" min="0" value="600"></label>
      <button data-role="delay-apply" class="primary">Apply</button>
    </div>
    <div class="row" style="margin-top:.5rem">
      <span class="muted">Presets:</span>
      <button data-preset="0">none</button>
      <button data-preset="150">fast 3G 150ms</button>
      <button data-preset="600">slow 600ms</button>
      <button data-preset="100-1200">flaky 100–1200ms</button>
    </div>
    <p class="mono muted" data-role="delay-current"></p>
  </div>

  <div class="panel" data-role="global-fault">
    <h3>Global fault injection</h3>
    <p class="muted">Fails a share of requests with a canned response before any handler runs. A per-endpoint fault wins over this.</p>
    <div class="row">
      <label class="inline-field"><span class="muted">rate</span><input data-role="fault-rate" type="number" min="0" max="1" step="0.05" value="0.25"></label>
      <label class="inline-field"><span class="muted">status</span><input data-role="fault-status" type="number" min="100" max="599" value="500"></label>
      <button data-role="fault-apply" class="primary">Apply</button>
      <button data-role="fault-clear">Clear</button>
    </div>
    <label class="field" style="margin-top:.5rem">
      <span>Fault body (JSON, optional)</span>
      <textarea data-role="fault-body" spellcheck="false" style="min-height:4rem"></textarea>
    </label>
    <p class="mono muted" data-role="fault-current"></p>
  </div>

  <div class="panel" data-role="proxy-target">
    <h3>Proxy target</h3>
    <p class="muted">Where unmocked requests go. A name from <code>proxy.targets</code> works too.</p>
    <div class="row">
      <input data-role="target-input" class="mono" placeholder="http://localhost:8080">
      <button data-role="target-apply" class="primary">Switch</button>
      <button data-role="target-clear" class="danger">Disable proxy</button>
    </div>
    <div class="row" style="margin-top:.5rem" data-role="target-presets"></div>
    <p class="mono muted" data-role="target-current"></p>
  </div>

  <div class="panel">
    <h3>Server</h3>
    <p class="muted">Reset restores every store, handler, delay, fault and scenario pin — the same thing <code>server.reset()</code> does.</p>
    <div class="row">
      <button data-role="reset" class="danger">Reset server</button>
      <button data-role="clear-log">Clear request log</button>
      <a class="btn" href="/__mockr/openapi.json">OpenAPI JSON</a>
      <a class="btn" href="/__mockr/swagger">Swagger UI</a>
    </div>
    <p class="muted" style="margin-bottom:0">Control routes used here: <code>/__mockr/delay</code>, <code>/__mockr/fault</code>, <code>/__mockr/target</code>, <code>/__mockr/reset</code>, <code>/__mockr/requests</code>.</p>
  </div>
</div>
`;

const SCRIPT = `
var $ = function (role) { return document.querySelector('[data-role="' + role + '"]'); };

function syncDelayMode() {
  var mode = $('delay-mode').value;
  $('delay-fixed-field').hidden = mode !== 'fixed';
  $('delay-min-field').hidden = mode !== 'jitter';
  $('delay-max-field').hidden = mode !== 'jitter';
}

async function loadDelay() {
  var state = await mockr.api('/__mockr/delay');
  var routeLevel = state.endpoints.filter(function (e) { return e.delay !== null; });
  $('delay-current').textContent =
    'global: ' + mockr.describeDelay(state.global) +
    (routeLevel.length ? ' · per-route: ' + routeLevel.map(function (e) { return e.url + ' ' + mockr.describeDelay(e.delay); }).join(', ') : '');
  if (state.global === null) { $('delay-mode').value = 'off'; }
  else if (typeof state.global === 'number') { $('delay-mode').value = 'fixed'; $('delay-fixed').value = state.global; }
  else { $('delay-mode').value = 'jitter'; $('delay-min').value = state.global.min; $('delay-max').value = state.global.max; }
  syncDelayMode();
}

async function applyDelay(value) {
  await mockr.api('/__mockr/delay', { method: 'PUT', body: JSON.stringify({ value: value }) });
  mockr.toast('Global delay ' + (value === null ? 'cleared' : 'set'), 'ok');
  await loadDelay();
}

async function loadFault() {
  var state = await mockr.api('/__mockr/fault');
  var perEndpoint = state.endpoints.filter(function (e) { return e.fault !== null; });
  $('fault-current').textContent =
    'global: ' + (state.global ? Math.round(state.global.rate * 100) + '% → ' + (state.global.status || 500) : 'off') +
    (perEndpoint.length ? ' · per-route: ' + perEndpoint.map(function (e) { return e.url + ' ' + Math.round(e.fault.rate * 100) + '%'; }).join(', ') : '');
  if (state.global) {
    $('fault-rate').value = state.global.rate;
    $('fault-status').value = state.global.status || 500;
    if (state.global.body !== undefined) $('fault-body').value = mockr.pretty(state.global.body);
  }
}

async function loadTarget() {
  var state = await mockr.api('/__mockr/target');
  $('target-current').textContent = 'target: ' + (state.target || 'none') + ' · proxy ' + (state.enabled ? 'on' : 'off');
  if (state.target) $('target-input').value = state.target;
  var names = state.targets ? Object.keys(state.targets) : [];
  $('target-presets').innerHTML = names.length
    ? '<span class="muted">Named:</span> ' + names.map(function (name) {
        return '<button data-target="' + mockr.esc(name) + '">' + mockr.esc(name) + '</button>';
      }).join(' ')
    : '';
  $('target-presets').querySelectorAll('button[data-target]').forEach(function (button) {
    button.addEventListener('click', function () { switchTarget(button.getAttribute('data-target')); });
  });
}

async function switchTarget(target) {
  await mockr.api('/__mockr/target', { method: 'PUT', body: JSON.stringify({ target: target }) });
  mockr.toast(target === null ? 'Proxy disabled' : 'Target switched', 'ok');
  await loadTarget();
}

$('delay-mode').addEventListener('change', syncDelayMode);
$('delay-apply').addEventListener('click', function () {
  var mode = $('delay-mode').value;
  if (mode === 'off') return applyDelay(null);
  if (mode === 'fixed') return applyDelay(Number($('delay-fixed').value));
  return applyDelay({ min: Number($('delay-min').value), max: Number($('delay-max').value) });
});
document.querySelectorAll('[data-preset]').forEach(function (button) {
  button.addEventListener('click', function () {
    var preset = button.getAttribute('data-preset');
    var parts = preset.split('-');
    applyDelay(parts.length === 2 ? { min: Number(parts[0]), max: Number(parts[1]) } : Number(preset));
  });
});

$('fault-apply').addEventListener('click', async function () {
  var payload = { rate: Number($('fault-rate').value), status: Number($('fault-status').value) };
  var raw = $('fault-body').value.trim();
  if (raw) {
    try { payload.body = JSON.parse(raw); }
    catch (err) { mockr.toast('Fault body is not valid JSON', 'error'); return; }
  }
  await mockr.api('/__mockr/fault', { method: 'PUT', body: JSON.stringify(payload) });
  mockr.toast('Global fault set', 'ok');
  await loadFault();
});
$('fault-clear').addEventListener('click', async function () {
  await mockr.api('/__mockr/fault', { method: 'DELETE' });
  mockr.toast('Global fault cleared', 'ok');
  await loadFault();
});

$('target-apply').addEventListener('click', function () { switchTarget($('target-input').value.trim()); });
$('target-clear').addEventListener('click', function () { switchTarget(null); });

$('reset').addEventListener('click', async function () {
  await mockr.api('/__mockr/reset', { method: 'POST' });
  mockr.toast('Server reset', 'ok');
  await Promise.all([loadDelay(), loadFault()]);
});
$('clear-log').addEventListener('click', async function () {
  await mockr.api('/__mockr/requests', { method: 'DELETE' });
  mockr.toast('Request log cleared', 'ok');
});

loadDelay();
loadFault();
loadTarget();
`;

export function renderSettingsPage(): string {
  return renderPage({
    active: 'settings',
    title: 'Settings',
    subtitle: 'Server-wide switches — latency, faults, proxy target and reset.',
    body: BODY,
    script: SCRIPT,
  });
}
