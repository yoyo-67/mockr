import type { ScenarioSiteState } from '../scenario-registry.js';
import { groupSites } from '../scenario-registry.js';
import { renderPage, esc } from './layout.js';

/**
 * Scenarios page — the config-level scenario switcher plus the per-endpoint
 * request-scenario pins (ADR-0003). Server-rendered: the set of scenarios is
 * fixed at boot, and the active pin is part of the page the server already
 * knows, so there is nothing to fetch.
 */

/** Config scenario switcher: one button per configured scenario. */
function renderScenarios(scenarios: string[], activeScenario: string | null): string {
  if (scenarios.length === 0) {
    return `<div class="panel"><h3>Config scenarios</h3><p class="muted">No scenarios configured. Add a <code>scenarios</code> map to the mockr config to switch whole data sets at once.</p></div>`;
  }
  const buttons = scenarios
    .map((name) => {
      const active = name === activeScenario ? ' active' : '';
      return `<button type="button" class="scenario${active}" data-scenario="${esc(name)}">${esc(name)}</button>`;
    })
    .join('\n');

  return `<div class="panel">
<h3>Config scenarios (${scenarios.length})</h3>
<p class="muted">Active: <code>${esc(activeScenario ?? 'none')}</code> — each switch resets the server first.</p>
<div class="row">
${buttons}
</div>
</div>`;
}

/**
 * Per-endpoint scenario pins, one collapsible section per domain. Each row is a
 * declaring site (verb + URL) with a button per scenario it declares; a pin
 * serves that scenario for that endpoint alone. See ADR-0003.
 */
function renderScenarioSites(sites: ScenarioSiteState[], globalPin: string | null): string {
  if (sites.length === 0) {
    return `<div class="panel"><h3>Request scenarios</h3><p class="muted">No endpoint declares request scenarios. Declare them per verb (e.g. <code>.get(url, { scenarios: { empty: … } })</code>) to switch one endpoint's response without touching the rest.</p></div>`;
  }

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
          return `<tr>
<td><span class="verb ${esc(site.method.toLowerCase())}">${esc(site.method)}</span></td>
<td class="mono">${esc(site.url)}</td>
<td><div class="row">${buttons}</div></td>
</tr>`;
        })
        .join('\n');

      const pinnedHere = groupedSites.filter((site) => site.pinned !== null).length;
      const badge = pinnedHere > 0 ? ` <span class="badge warn">${pinnedHere} pinned</span>` : '';
      return `<details open data-group="${esc(group)}">
<summary>${esc(group)} <span class="muted">(${groupedSites.length})</span>${badge}</summary>
<table><tbody>
${rows}
</tbody></table>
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

  return `<div class="panel">
<h3>Request scenarios (${sites.length} endpoints, ${pinnedCount} pinned)</h3>
<p class="muted">A pin serves that scenario for its own endpoint whenever the request names none itself. An <code>x-mockr-scenario</code> header or <code>?_scenario=</code> still wins. Endpoint state is untouched.</p>
${sections}
</div>

<div class="panel" style="margin-top:.75rem">
<h3>Global fallback</h3>
<p class="muted">Used only by endpoints holding no pin of their own.</p>
<div class="row">
${globalButtons}
<button type="button" class="scenario danger" data-clear-pins="1">Clear all pins</button>
</div>
</div>`;
}

const SCRIPT = `
function reloadAfter(promise) { promise.then(function () { location.reload(); }); }

document.querySelectorAll('button[data-scenario]').forEach(function (button) {
  button.addEventListener('click', function () {
    reloadAfter(mockr.api('/__mockr/scenario', { method: 'POST', body: JSON.stringify({ name: button.dataset.scenario }) }));
  });
});

function pin(payload) { return mockr.api('/__mockr/request-scenario', { method: 'POST', body: JSON.stringify(payload) }); }

document.querySelectorAll('button[data-scenario-url]').forEach(function (button) {
  button.addEventListener('click', function () {
    reloadAfter(pin({
      url: button.dataset.scenarioUrl,
      method: button.dataset.scenarioMethod,
      name: button.dataset.scenarioName || null
    }));
  });
});
document.querySelectorAll('button[data-scenario-global]').forEach(function (button) {
  button.addEventListener('click', function () { reloadAfter(pin({ name: button.dataset.scenarioName || null })); });
});
document.querySelectorAll('button[data-clear-pins]').forEach(function (button) {
  button.addEventListener('click', function () {
    reloadAfter(mockr.api('/__mockr/request-scenario', { method: 'DELETE' }));
  });
});
`;

export interface ScenariosPageState {
  scenarios: string[];
  activeScenario: string | null;
  scenarioSites: ScenarioSiteState[];
  pinnedRequestScenario: string | null;
}

export function renderScenariosPage(state: ScenariosPageState): string {
  return renderPage({
    active: 'scenarios',
    title: 'Scenarios',
    subtitle: 'Switch whole data sets, or pin one endpoint to its own scenario.',
    body: `${renderScenarios(state.scenarios, state.activeScenario)}
<div style="height:.75rem"></div>
${renderScenarioSites(state.scenarioSites, state.pinnedRequestScenario)}`,
    script: SCRIPT,
  });
}
