import { useCallback, useEffect, useState } from 'react';
import {
  api,
  formatDelay,
  formatFault,
  type DelayState,
  type Endpoint,
  type FaultState,
  type PanelState,
  type TargetState,
} from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import { Button, LinkButton, Panel, SectionTitle } from '../components/ui.js';

/**
 * Overview — the server at a glance: how much surface it serves, which scenario
 * is active, what latency and faults are switched on, and where unmocked
 * traffic goes. Anything you can change lives on its own page; this one reads.
 */

const CONTROL_APIS: Array<{ path: string; desc: string }> = [
  { path: '/__mockr/openapi.json', desc: 'OpenAPI 3.1 export — import into Postman/Insomnia/Bruno' },
  { path: '/__mockr/swagger', desc: 'Swagger UI over the live export' },
  { path: '/__mockr/endpoints', desc: 'Registered endpoints as JSON' },
  { path: '/__mockr/requests', desc: 'Request log (and /stream for SSE)' },
  { path: '/__mockr/delay', desc: 'Global + per-route delay' },
  { path: '/__mockr/fault', desc: 'Global + per-route fault injection' },
  { path: '/__mockr/target', desc: 'Proxy target' },
  { path: '/__mockr/state', desc: 'Scenario state' },
];

function Card({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Panel>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-0.5 text-[1.3rem] leading-tight font-semibold tracking-tight">
        {value}
        {sub ? <span className="ml-1 text-xs font-normal text-muted">{sub}</span> : null}
      </div>
    </Panel>
  );
}

export function OverviewPage() {
  const toast = useToast();
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [state, setState] = useState<PanelState | null>(null);
  const [delay, setDelay] = useState<DelayState | null>(null);
  const [fault, setFault] = useState<FaultState | null>(null);
  const [target, setTarget] = useState<TargetState | null>(null);

  const load = useCallback(async () => {
    try {
      const [eps, panel, delayState, faultState, targetState] = await Promise.all([
        api.endpoints(),
        api.state(),
        api.delay(),
        api.fault(),
        api.target(),
      ]);
      setEndpoints(eps);
      setState(panel);
      setDelay(delayState);
      setFault(faultState);
      setTarget(targetState);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const disabled = endpoints.filter((ep) => !ep.enabled).length;
  const groups = new Set(endpoints.map((ep) => ep.group));
  const routeDelays = delay?.endpoints.filter((ep) => ep.delay !== null).length ?? 0;
  const routeFaults = fault?.endpoints.filter((ep) => ep.fault !== null).length ?? 0;
  const pinned = state?.requestScenario.endpoints.filter((site) => site.pinned !== null).length ?? 0;

  return (
    <Page
      href="/__mockr/"
      title="Overview"
      subtitle={
        target?.runtime === 'worker'
          ? 'Served by a service worker in this browser. Unmocked requests go to the real backend.'
          : 'Local mock server. Unmocked requests are proxied upstream.'
      }
    >
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(11rem,1fr))]">
        <Card label="Routes" value={endpoints.length} sub={disabled ? `${disabled} disabled` : 'all enabled'} />
        <Card label="Groups" value={groups.size} />
        <Card
          label="Scenario"
          value={state?.activeScenario ?? 'none'}
          sub={pinned ? `${pinned} endpoint pins` : state?.scenarios.length ? `${state.scenarios.length} configured` : 'none configured'}
        />
        <Card
          label="Global delay"
          value={formatDelay(delay?.global ?? null)}
          sub={routeDelays ? `+ ${routeDelays} per-route` : undefined}
        />
        <Card
          label="Fault injection"
          value={formatFault(fault?.global ?? null)}
          sub={routeFaults ? `+ ${routeFaults} per-route` : undefined}
        />
        <Card
          label="Proxy target"
          value={
            // A URL is one long token: truncate rather than let it wrap mid-port.
            <span title={target?.target ?? undefined} className="block truncate font-mono text-[13px]">
              {target?.target ?? (target?.runtime === 'worker' ? 'network' : 'none')}
            </span>
          }
          sub={
            target?.target
              ? target.enabled
                ? undefined
                : 'disabled'
              : target?.runtime === 'worker'
                ? 'unmocked → network'
                : 'unmocked → 404'
          }
        />
      </div>

      <Panel className="mt-3">
        <SectionTitle right={<Button onClick={() => void load()}>Refresh</Button>}>Go to</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <LinkButton href="/__mockr/ui/routes">Routes &amp; stores</LinkButton>
          <LinkButton href="/__mockr/ui/scenarios">Scenarios &amp; pins</LinkButton>
          <LinkButton href="/__mockr/ui/settings">Latency &amp; faults</LinkButton>
          <LinkButton href="/__mockr/swagger">Swagger UI</LinkButton>
          <Button
            variant="danger"
            onClick={async () => {
              if (await toast.run(() => api.reset(), 'Server reset')) await load();
            }}
          >
            Reset server
          </Button>
        </div>
      </Panel>

      <Panel className="mt-3">
        <SectionTitle>Control APIs</SectionTitle>
        <ul className="m-0 list-none p-0">
          {CONTROL_APIS.map((entry) => (
            <li key={entry.path} className="py-0.5">
              <a href={entry.path} className="font-mono text-[12.5px] text-accent hover:underline">
                {entry.path}
              </a>{' '}
              <span className="text-muted">{entry.desc}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </Page>
  );
}
