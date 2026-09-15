import type { InternalEndpoint } from './control-routes.js';
import { deriveGroup, groupSites, type ScenarioSiteState } from './scenario-registry.js';

/**
 * Renders the `/__mockr/` landing page: a bare-minimum pure-HTML index linking
 * the internal control APIs and every registered mock route. GET routes are
 * clickable; other verbs are listed (can't be followed from an anchor).
 */

interface RouteRow {
  url: string;
  verbs: string[];
  kind: 'data' | 'handler' | 'static' | 'ws';
  enabled: boolean;
  group: string;
}

const CONTROL_APIS: Array<{ path: string; desc: string }> = [
  { path: '/__mockr/openapi.json', desc: 'OpenAPI 3.1 export (import into Postman/Insomnia/Bruno)' },
  { path: '/__mockr/swagger', desc: 'Swagger UI — interactive API docs for the served surface' },
  { path: '/__mockr/endpoints', desc: 'Registered endpoints as JSON' },
  { path: '/__mockr/target', desc: 'Current proxy target' },
  { path: '/__mockr/sessions', desc: 'Recorded sessions' },
  { path: '/__mockr/mem-sessions', desc: 'In-memory replay sessions' },
];

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function routeRows(endpoints: InternalEndpoint[]): RouteRow[] {
  const rows: RouteRow[] = [];
  for (const ep of endpoints) {
    const url = typeof ep.url === 'string' ? ep.url : ep.url.source;
    if (url.startsWith('/__mockr')) continue;
    let verbs: string[];
    let kind: RouteRow['kind'];
    if (ep.wsRuntime) { verbs = ['WS']; kind = 'ws'; }
    else if (ep.methods) { verbs = Object.keys(ep.methods).map((v) => v.toUpperCase()); kind = 'handler'; }
    else if (ep.isData) { verbs = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']; kind = 'data'; }
    else if (ep.isHandler && ep.method) { verbs = [ep.method.toUpperCase()]; kind = 'handler'; }
    else { verbs = [(ep.method || 'GET').toUpperCase()]; kind = 'static'; }
    rows.push({ url, verbs, kind, enabled: !ep.disabled, group: deriveGroup(url) });
  }
  return rows;
}

/**
 * A followable href: `:param` filled with the param name as a sample value
 * (path-to-regexp matches any segment) and `*` wildcards with `_`. The link
 * text still shows the original pattern. Non-GET routes are linked too — a
 * click does a GET, but the href is handy to copy / open in the browser.
 */
function hrefFor(url: string): string {
  return url.replace(/:([A-Za-z0-9_]+)/g, '$1').replace(/\*+/g, '_');
}

/**
 * Scenario switcher: one button per configured scenario, POSTing to
 * `/__mockr/scenario` and reloading so the active marker updates. Omitted
 * entirely when the config declares no scenarios.
 */
function renderScenarios(scenarios: string[], activeScenario: string | null): string {
  if (scenarios.length === 0) return '';
  const buttons = scenarios
    .map((name) => {
      const active = name === activeScenario ? ' active' : '';
      return `<button type="button" class="scenario${active}" data-scenario="${esc(name)}">${esc(name)}</button>`;
    })
    .join('\n');

  return `
<h2>Scenarios (${scenarios.length})</h2>
<p class="desc">Active: <code>${esc(activeScenario ?? 'none')}</code> — each switch resets the server first.</p>
<div class="scenarios">
${buttons}
</div>
<script>
document.querySelectorAll('button[data-scenario]').forEach(function (button) {
  button.addEventListener('click', function () {
    fetch('/__mockr/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: button.dataset.scenario }),
    }).then(function () { location.reload(); });
  });
});
</script>
`;
}

/**
 * Per-endpoint scenario switcher, one `<details>` per domain. Each row is a
 * declaring site (verb + URL) with a `<select>` of the scenarios it declares;
 * choosing one pins that endpoint alone, so several endpoints can each hold
 * their own scenario at once. The global fallback keeps its own row, and
 * "Clear all" drops every pin. See ADR-0003.
 */
function renderScenarioSites(sites: ScenarioSiteState[], globalPin: string | null): string {
  if (sites.length === 0) return '';

  const pinButton = (site: ScenarioSiteState, name: string | null): string => {
    const active = site.pinned === name ? ' active' : '';
    return `<button type="button" class="scenario${active}" data-scenario-url="${esc(site.url)}" data-scenario-method="${esc(site.method)}" data-scenario-name="${esc(name ?? '')}">${esc(name ?? 'none')}</button>`;
  };

  const pinnedCount = sites.filter((site) => site.pinned !== null).length;
  const sections = groupSites(sites)
    .map(({ group, sites: groupedSites }) => {
      const rows = groupedSites
        .map((site) => {
          const buttons = [pinButton(site, null), ...site.names.map((name) => pinButton(site, name))].join('\n');
          return `<li class="site">
<span class="verb">${esc(site.method)}</span>
<code>${esc(site.url)}</code>
<span class="scenarios">
${buttons}
</span>
</li>`;
        })
        .join('\n');

      const pinnedHere = groupedSites.filter((site) => site.pinned !== null).length;
      const badge = pinnedHere > 0 ? ` <span class="badge">${pinnedHere} pinned</span>` : '';
      return `<details open data-group="${esc(group)}">
<summary>${esc(group)} <span class="desc">(${groupedSites.length})</span>${badge}</summary>
<ul>
${rows}
</ul>
</details>`;
    })
    .join('\n');

  const globalNames = [...new Set(sites.flatMap((site) => site.names))];
  const globalButtons = [null, ...globalNames]
    .map((name) => {
      const active = globalPin === name ? ' active' : '';
      return `<button type="button" class="scenario${active}" data-scenario-global="1" data-scenario-name="${esc(name ?? '')}">${esc(name ?? 'none')}</button>`;
    })
    .join('\n');

  return `
<h2>Request scenarios (${sites.length} endpoints, ${pinnedCount} pinned)</h2>
<p class="desc">A pin serves that scenario for its own endpoint whenever the request names none itself. An <code>x-mockr-scenario</code> header or <code>?_scenario=</code> still wins. State is untouched.</p>
${sections}
<h2>Global fallback</h2>
<p class="desc">Used only by endpoints holding no pin of their own.</p>
<div class="scenarios">
${globalButtons}
<button type="button" class="scenario clear" data-clear-pins="1">Clear all pins</button>
</div>
<script>
function mockrPin(payload) {
  fetch('/__mockr/request-scenario', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then(function () { location.reload(); });
}
document.querySelectorAll('button[data-scenario-url]').forEach(function (button) {
  button.addEventListener('click', function () {
    mockrPin({
      url: button.dataset.scenarioUrl,
      method: button.dataset.scenarioMethod,
      name: button.dataset.scenarioName || null,
    });
  });
});
document.querySelectorAll('button[data-scenario-global]').forEach(function (button) {
  button.addEventListener('click', function () { mockrPin({ name: button.dataset.scenarioName || null }); });
});
document.querySelectorAll('button[data-clear-pins]').forEach(function (button) {
  button.addEventListener('click', function () {
    fetch('/__mockr/request-scenario', { method: 'DELETE' }).then(function () { location.reload(); });
  });
});
</script>
`;
}

/** Mocked routes bucketed by domain, one collapsible section each. */
function renderRouteGroups(rows: RouteRow[]): string {
  const byGroup = new Map<string, RouteRow[]>();
  for (const row of rows) {
    const bucket = byGroup.get(row.group);
    if (bucket) bucket.push(row);
    else byGroup.set(row.group, [row]);
  }

  return [...byGroup]
    .map(
      ([group, groupedRows]) => `<details open data-route-group="${esc(group)}">
<summary>${esc(group)} <span class="desc">(${groupedRows.length})</span></summary>
<ul>
${groupedRows.map(renderRouteRow).join('\n')}
</ul>
</details>`,
    )
    .join('\n');
}

function renderRouteRow(row: RouteRow): string {
  const verbs = row.verbs.map((v) => `<span class="verb">${esc(v)}</span>`).join(' ');
  const title = row.verbs.includes('GET') ? '' : ` title="${esc(row.verbs.join(', '))} — link opens as GET"`;
  const url = `<a href="${esc(hrefFor(row.url))}"${title}>${esc(row.url)}</a>`;
  const off = row.enabled ? '' : ' <span class="off">(disabled)</span>';
  return `<li>${verbs} ${url}<span class="kind">${row.kind}</span>${off}</li>`;
}

export interface LandingPageState {
  scenarios: string[];
  activeScenario: string | null;
  /** Per-request scenario names collected from every endpoint's verb specs. */
  requestScenarios?: string[];
  /** Name pinned via `POST /__mockr/request-scenario { name }`, or null. */
  pinnedRequestScenario?: string | null;
  /** Every scenario-declaring site with its group and current pin (ADR-0003). */
  scenarioSites?: ScenarioSiteState[];
}

export function renderLandingPage(endpoints: InternalEndpoint[], state?: LandingPageState): string {
  const rows = routeRows(endpoints);
  const scenarios = renderScenarios(state?.scenarios ?? [], state?.activeScenario ?? null);
  const requestScenarios = renderScenarioSites(
    state?.scenarioSites ?? [],
    state?.pinnedRequestScenario ?? null,
  );
  const controlList = CONTROL_APIS.map(
    (a) => `<li><a href="${esc(a.path)}">${esc(a.path)}</a> <span class="desc">${esc(a.desc)}</span></li>`,
  ).join('\n');
  const routeList = rows.length
    ? renderRouteGroups(rows)
    : '<ul><li class="desc">No mock routes registered — every request is proxied.</li></ul>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>mockr</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; color: #222; }
  h1 { margin: 0 0 .25rem; }
  h2 { margin: 2rem 0 .5rem; font-size: 1rem; border-bottom: 1px solid #ddd; padding-bottom: .25rem; }
  ul { list-style: none; padding: 0; }
  li { padding: .25rem 0; }
  a { color: #0357; text-decoration: none; }
  a:hover { text-decoration: underline; }
  code { background: #f4f4f4; padding: .05rem .35rem; border-radius: 3px; }
  .verb { display: inline-block; min-width: 3.5rem; font: 11px monospace; color: #fff; background: #567; padding: .05rem .3rem; border-radius: 3px; text-align: center; }
  .kind { color: #999; font-size: 11px; margin-left: .5rem; }
  .desc { color: #777; }
  .off { color: #b00; }
  .scenarios { display: flex; flex-wrap: wrap; gap: .35rem; }
  button.scenario { font: 12px system-ui, sans-serif; color: #222; background: #f4f4f4; border: 1px solid #ddd; border-radius: 3px; padding: .2rem .5rem; cursor: pointer; }
  button.scenario:hover { background: #e9e9e9; }
  button.scenario.active { color: #fff; background: #567; border-color: #567; }
  details { margin: .35rem 0; }
  summary { cursor: pointer; font-weight: 600; }
  summary .desc { font-weight: 400; }
  .badge { font: 11px system-ui, sans-serif; color: #fff; background: #690; border-radius: 3px; padding: .05rem .3rem; }
  li.site { display: flex; align-items: center; gap: .4rem; flex-wrap: wrap; }
  li.site code { flex: 0 1 auto; }
  button.scenario.clear { margin-left: .5rem; color: #b00; }
</style>
</head>
<body>
<h1>mockr</h1>
<p class="desc">Local mock server. Unmocked requests are proxied upstream.</p>

<h2>Internal APIs</h2>
<ul>
${controlList}
</ul>

${scenarios}
${requestScenarios}
<h2>Mocked routes (${rows.length})</h2>
${routeList}
</body>
</html>
`;
}
