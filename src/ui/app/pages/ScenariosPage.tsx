import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type PanelState, type ScenarioSite } from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import { Badge, Button, Panel, SectionTitle, Verb } from '../components/ui.js';
import { TempScenariosPanel } from './TempScenariosPanel.js';

/**
 * Scenarios — the config-level switcher (whole data sets at once) and the
 * per-endpoint request-scenario pins, where several endpoints can each hold
 * their own scenario. See ADR-0003.
 */

function PinButton({
  active,
  label,
  title,
  onClick,
}: {
  active: boolean;
  label: string;
  /** Accessible name — several buttons share a label like "none" or "empty". */
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-md border px-2 py-0.5 text-xs ${
        active
          ? 'border-accent bg-accent text-white'
          : 'border-line bg-panel text-ink hover:border-accent hover:text-accent'
      }`}
    >
      {label}
    </button>
  );
}

export function ScenariosPage() {
  const toast = useToast();
  const [state, setState] = useState<PanelState | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api.state());
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const sites = state?.requestScenario.endpoints ?? [];

  const byGroup = useMemo(() => {
    const groups = new Map<string, ScenarioSite[]>();
    for (const site of sites) {
      const bucket = groups.get(site.group);
      if (bucket) bucket.push(site);
      else groups.set(site.group, [site]);
    }
    return [...groups];
  }, [sites]);

  const globalNames = useMemo(() => [...new Set(sites.flatMap((site) => site.names))], [sites]);
  const pinnedCount = sites.filter((site) => site.pinned !== null).length;

  const pin = async (payload: { url?: string; method?: string; name: string | null }) => {
    if (await toast.run(() => api.pinScenario(payload), 'Pin updated')) await load();
  };

  return (
    <Page
      href="/__mockr/ui/scenarios"
      title="Scenarios"
      subtitle="Override a route temporarily, switch whole data sets, or pin one endpoint to its own scenario."
    >
      <TempScenariosPanel />

      <Panel className="mt-3">
        <SectionTitle>Config scenarios ({state?.scenarios.length ?? 0})</SectionTitle>
        {state && state.scenarios.length > 0 ? (
          <>
            <p className="text-muted">
              Active: <code className="font-mono">{state.activeScenario ?? 'none'}</code> — each switch resets the
              server first.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {state.scenarios.map((name) => (
                <PinButton
                  key={name}
                  label={name}
                  title={`Apply config scenario ${name}`}
                  active={state.activeScenario === name}
                  onClick={async () => {
                    if (await toast.run(() => api.scenario(name), `Scenario '${name}' applied`)) await load();
                  }}
                />
              ))}
            </div>
          </>
        ) : (
          <p className="text-muted">
            No scenarios configured. Add a <code className="font-mono">scenarios</code> map to the mockr config to
            switch whole data sets at once.
          </p>
        )}
      </Panel>

      <Panel className="mt-3">
        <SectionTitle>{`Request scenarios (${sites.length} endpoints, ${pinnedCount} pinned)`}</SectionTitle>
        {sites.length === 0 ? (
          <p className="text-muted">
            No endpoint declares request scenarios. Declare them per verb (e.g.{' '}
            <code className="font-mono">.get(url, {'{ scenarios: { empty: … } }'})</code>) to switch one endpoint's
            response without touching the rest.
          </p>
        ) : (
          <>
            <p className="text-muted">
              A pin serves that scenario for its own endpoint whenever the request names none itself. An{' '}
              <code className="font-mono">x-mockr-scenario</code> header or <code className="font-mono">?_scenario=</code>{' '}
              still wins. Endpoint state is untouched.
            </p>
            {byGroup.map(([group, groupSites]) => {
              const pinnedHere = groupSites.filter((site) => site.pinned !== null).length;
              return (
                <details key={group} open className="border-t border-line first:border-t-0">
                  <summary className="cursor-pointer py-2 font-semibold">
                    {group} <span className="font-normal text-muted">({groupSites.length})</span>{' '}
                    {pinnedHere > 0 ? <Badge tone="warn">{pinnedHere} pinned</Badge> : null}
                  </summary>
                  <table className="w-full table-fixed border-collapse">
                    <colgroup>
                      <col className="w-[4.5rem]" />
                      <col />
                      <col className="w-[18rem]" />
                    </colgroup>
                    <tbody>
                      {groupSites.map((site) => (
                        <tr key={`${site.method} ${site.url}`}>
                          <td className="border-b border-line px-2 py-1.5">
                            <Verb verb={site.method} />
                          </td>
                          <td className="border-b border-line px-2 py-1.5 font-mono text-[12.5px] break-all">
                            {site.url}
                          </td>
                          <td className="border-b border-line px-2 py-1.5">
                            <div className="flex flex-wrap gap-1.5">
                              <PinButton
                                label="none"
                                title={`Clear pin on ${site.method} ${site.url}`}
                                active={site.pinned === null}
                                onClick={() => void pin({ url: site.url, method: site.method, name: null })}
                              />
                              {site.names.map((name) => (
                                <PinButton
                                  key={name}
                                  label={name}
                                  title={`Pin ${name} on ${site.method} ${site.url}`}
                                  active={site.pinned === name}
                                  onClick={() => void pin({ url: site.url, method: site.method, name })}
                                />
                              ))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              );
            })}
          </>
        )}
      </Panel>

      {sites.length > 0 ? (
        <Panel className="mt-3">
          <SectionTitle>Global fallback</SectionTitle>
          <p className="text-muted">Used only by endpoints holding no pin of their own.</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <PinButton
              label="none"
              title="Clear the global fallback pin"
              active={state?.requestScenario.global === null}
              onClick={() => void pin({ name: null })}
            />
            {globalNames.map((name) => (
              <PinButton
                key={name}
                label={name}
                title={`Pin ${name} as the global fallback`}
                active={state?.requestScenario.global === name}
                onClick={() => void pin({ name })}
              />
            ))}
            <Button
              variant="danger"
              onClick={async () => {
                if (await toast.run(() => api.clearPins(), 'All pins cleared')) await load();
              }}
            >
              Clear all pins
            </Button>
          </div>
        </Panel>
      ) : null}
    </Page>
  );
}
