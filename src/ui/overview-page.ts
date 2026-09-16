import type { InternalEndpoint } from '../control-routes.js';
import { endpointVerbs } from '../control-routes.js';
import { deriveGroup } from '../scenario-registry.js';
import { renderPage, esc } from './layout.js';

/**
 * Overview — what this mock server is doing right now: how many routes it
 * serves, which scenario is active, what latency and faults are switched on,
 * where unmocked traffic goes, and the last few requests. Counts are rendered
 * server-side; the live switches are filled in from the control APIs.
 */

const CONTROL_APIS: Array<{ path: string; desc: string }> = [
  { path: '/__mockr/openapi.json', desc: 'OpenAPI 3.1 export — import into Postman/Insomnia/Bruno' },
  { path: '/__mockr/swagger', desc: 'Swagger UI over the live export' },
  { path: '/__mockr/endpoints', desc: 'Registered endpoints as JSON' },
  { path: '/__mockr/requests', desc: 'Request log (and `/stream` for SSE)' },
  { path: '/__mockr/delay', desc: 'Global + per-route delay' },
  { path: '/__mockr/fault', desc: 'Global + per-route fault injection' },
  { path: '/__mockr/target', desc: 'Proxy target' },
  { path: '/__mockr/state', desc: 'Scenario state' },
  { path: '/__mockr/sessions', desc: 'Recorded sessions' },
  { path: '/__mockr/mem-sessions', desc: 'In-memory replay sessions' },
];

export interface OverviewState {
  scenarios: string[];
  activeScenario: string | null;
  pinnedSites: number;
}

function card(label: string, value: string, sub?: string): string {
  return `<div class="panel card"><div class="label">${esc(label)}</div><div class="value">${value}${sub ? ` <small>${esc(sub)}</small>` : ''}</div></div>`;
}

const SCRIPT = `
async function load() {
  var results = await Promise.all([
    mockr.api('/__mockr/delay'),
    mockr.api('/__mockr/fault'),
    mockr.api('/__mockr/target'),
    mockr.api('/__mockr/requests?limit=8')
  ]);
  var delay = results[0], fault = results[1], target = results[2], log = results[3];

  var routeDelays = delay.endpoints.filter(function (e) { return e.delay !== null; }).length;
  document.querySelector('[data-live="delay"]').innerHTML = mockr.describeDelay(delay.global) +
    (routeDelays ? ' <small>+ ' + routeDelays + ' per-route</small>' : '');

  var routeFaults = fault.endpoints.filter(function (e) { return e.fault !== null; }).length;
  document.querySelector('[data-live="fault"]').innerHTML = (fault.global ? Math.round(fault.global.rate * 100) + '% → ' + (fault.global.status || 500) : 'off') +
    (routeFaults ? ' <small>+ ' + routeFaults + ' per-route</small>' : '');

  document.querySelector('[data-live="target"]').innerHTML = target.target
    ? '<span class="mono" style="font-size:13px">' + mockr.esc(target.target) + '</span>' + (target.enabled ? '' : ' <small>disabled</small>')
    : 'none <small>unmocked → 404</small>';

  var recent = document.querySelector('[data-live="recent"]');
  recent.innerHTML = log.entries.length
    ? '<table><tbody>' + log.entries.map(function (entry) {
        return '<tr><td><span class="' + mockr.verbClass(entry.method) + '">' + entry.method + '</span></td>' +
          '<td class="mono">' + mockr.esc(entry.path) + '</td>' +
          '<td class="' + mockr.statusClass(entry.status) + '">' + entry.status + '</td>' +
          '<td class="muted mono">' + entry.durationMs + 'ms</td>' +
          '<td><span class="badge">' + entry.source + '</span></td></tr>';
      }).join('') + '</tbody></table>'
    : '<div class="empty">No traffic yet — hit a route and it shows up here.</div>';
}

document.querySelector('[data-role="reset"]').addEventListener('click', async function () {
  await mockr.api('/__mockr/reset', { method: 'POST' });
  mockr.toast('Server reset', 'ok');
  load();
});
document.querySelector('[data-role="refresh"]').addEventListener('click', load);

load();
setInterval(load, 4000);
`;

export function renderOverviewPage(endpoints: InternalEndpoint[], state: OverviewState): string {
  const served = endpoints.filter((ep) => {
    const url = typeof ep.url === 'string' ? ep.url : ep.url.source;
    return !url.startsWith('/__mockr');
  });
  const disabled = served.filter((ep) => ep.disabled).length;
  const groups = new Set(served.map((ep) => deriveGroup(typeof ep.url === 'string' ? ep.url : ep.url.source)));
  const wsCount = served.filter((ep) => ep.wsRuntime).length;

  const controlList = CONTROL_APIS.map(
    (api) => `<li><a class="mono" href="${esc(api.path)}">${esc(api.path)}</a> <span class="muted">${esc(api.desc)}</span></li>`,
  ).join('\n');

  const routePreview = served
    .slice(0, 8)
    .map((ep) => {
      const url = typeof ep.url === 'string' ? ep.url : ep.url.source;
      const verbs = endpointVerbs(ep)
        .map((verb) => `<span class="verb ${esc(verb.toLowerCase())}">${esc(verb)}</span>`)
        .join(' ');
      return `<tr><td style="white-space:nowrap">${verbs}</td><td class="mono">${esc(url)}</td>${ep.disabled ? '<td><span class="badge off">disabled</span></td>' : '<td></td>'}</tr>`;
    })
    .join('\n');

  const body = `
<div class="grid cards">
  ${card('Routes', String(served.length), disabled ? `${disabled} disabled` : wsCount ? `${wsCount} ws` : 'all enabled')}
  ${card('Groups', String(groups.size))}
  ${card('Scenario', esc(state.activeScenario ?? 'none'), state.scenarios.length ? `${state.scenarios.length} configured` : 'none configured')}
  ${card('Pinned endpoints', String(state.pinnedSites))}
  <div class="panel card"><div class="label">Global delay</div><div class="value" data-live="delay">…</div></div>
  <div class="panel card"><div class="label">Fault injection</div><div class="value" data-live="fault">…</div></div>
  <div class="panel card"><div class="label">Proxy target</div><div class="value" data-live="target">…</div></div>
</div>

<div class="split" style="margin-top:.75rem">
  <div class="panel">
    <div class="row spread">
      <h3 style="margin:0">Recent traffic</h3>
      <div class="row"><a class="btn" href="/__mockr/ui/traffic">Live view</a><button data-role="refresh">Refresh</button></div>
    </div>
    <div data-live="recent"><div class="empty">Loading…</div></div>
  </div>

  <div class="panel">
    <div class="row spread">
      <h3 style="margin:0">Routes</h3>
      <a class="btn" href="/__mockr/ui/routes">All ${served.length} routes</a>
    </div>
    ${served.length ? `<table><colgroup><col style="width:13rem"><col><col style="width:6rem"></colgroup><tbody>${routePreview}</tbody></table>` : '<div class="empty">No mock routes registered — every request is proxied.</div>'}
  </div>
</div>

<div class="split" style="margin-top:.75rem">
  <div class="panel">
    <h3>Quick actions</h3>
    <div class="row">
      <a class="btn" href="/__mockr/ui/console">Send a request</a>
      <a class="btn" href="/__mockr/ui/settings">Latency &amp; faults</a>
      <a class="btn" href="/__mockr/ui/scenarios">Scenarios</a>
      <button data-role="reset" class="danger">Reset server</button>
    </div>
  </div>

  <div class="panel">
    <h3>Control APIs</h3>
    <ul style="list-style:none; padding:0; margin:0">
${controlList}
    </ul>
  </div>
</div>
`;

  return renderPage({
    active: 'overview',
    title: 'Overview',
    subtitle: 'Local mock server. Unmocked requests are proxied upstream.',
    body,
    script: SCRIPT,
  });
}
