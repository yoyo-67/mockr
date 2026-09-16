import { useCallback, useEffect, useState } from 'react';
import {
  api,
  formatDelay,
  formatFault,
  type DelayState,
  type Endpoint,
  type FaultState,
  type PanelState,
  type RequestEntry,
  type TargetState,
} from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import { Badge, Button, Empty, LinkButton, Panel, SectionTitle, Verbs, statusTone } from '../components/ui.js';

/**
 * Overview — what this mock server is doing right now: how much surface it
 * serves, which scenario is active, what latency and faults are switched on,
 * where unmocked traffic goes, and the last few requests.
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
  { path: '/__mockr/sessions', desc: 'Recorded sessions' },
  { path: '/__mockr/mem-sessions', desc: 'In-memory replay sessions' },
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
  const [recent, setRecent] = useState<RequestEntry[]>([]);

  const load = useCallback(async () => {
    try {
      const [eps, panel, delayState, faultState, targetState, log] = await Promise.all([
        api.endpoints(),
        api.state(),
        api.delay(),
        api.fault(),
        api.target(),
        api.requests(8),
      ]);
      setEndpoints(eps);
      setState(panel);
      setDelay(delayState);
      setFault(faultState);
      setTarget(targetState);
      setRecent(log.entries);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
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
      subtitle="Local mock server. Unmocked requests are proxied upstream."
    >
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(11rem,1fr))]">
        <Card
          label="Routes"
          value={endpoints.length}
          sub={disabled ? `${disabled} disabled` : 'all enabled'}
        />
        <Card label="Groups" value={groups.size} />
        <Card
          label="Scenario"
          value={state?.activeScenario ?? 'none'}
          sub={state?.scenarios.length ? `${state.scenarios.length} configured` : 'none configured'}
        />
        <Card label="Pinned endpoints" value={pinned} />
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
          value={<span className="font-mono text-[13px] break-all">{target?.target ?? 'none'}</span>}
          sub={target?.target ? (target.enabled ? undefined : 'disabled') : 'unmocked → 404'}
        />
      </div>

      <div className="mt-3 grid items-start gap-3 lg:grid-cols-2">
        <Panel>
          <SectionTitle
            right={
              <div className="flex gap-2">
                <LinkButton href="/__mockr/ui/traffic">Live view</LinkButton>
                <Button onClick={() => void load()}>Refresh</Button>
              </div>
            }
          >
            Recent traffic
          </SectionTitle>
          {recent.length === 0 ? (
            <Empty>No traffic yet — hit a route and it shows up here.</Empty>
          ) : (
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-[4.5rem]" />
                <col />
                <col className="w-[3.5rem]" />
                <col className="w-[4.5rem]" />
                <col className="w-[4.5rem]" />
              </colgroup>
              <tbody>
                {recent.map((entry) => (
                  <tr key={entry.id}>
                    <td className="border-b border-line px-2 py-1">
                      <Verbs verbs={[entry.method]} />
                    </td>
                    <td className="border-b border-line px-2 py-1 font-mono text-[12.5px] break-all">{entry.path}</td>
                    <td className={`border-b border-line px-2 py-1 ${statusTone(entry.status)}`}>{entry.status}</td>
                    <td className="border-b border-line px-2 py-1 font-mono text-muted">{entry.durationMs}ms</td>
                    <td className="border-b border-line px-2 py-1">
                      <Badge>{entry.source}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel>
          <SectionTitle right={<LinkButton href="/__mockr/ui/routes">All {endpoints.length} routes</LinkButton>}>
            Routes
          </SectionTitle>
          {endpoints.length === 0 ? (
            <Empty>No mock routes registered — every request is proxied.</Empty>
          ) : (
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-[8.5rem]" />
                <col />
                <col className="w-[6rem]" />
              </colgroup>
              <tbody>
                {endpoints.slice(0, 8).map((ep) => (
                  <tr key={`${ep.method} ${ep.url}`}>
                    <td className="border-b border-line px-2 py-1">
                      <Verbs verbs={ep.verbs} />
                    </td>
                    <td className="border-b border-line px-2 py-1 font-mono text-[12.5px] break-all">{ep.url}</td>
                    <td className="border-b border-line px-2 py-1">
                      {ep.enabled ? null : <Badge tone="danger">disabled</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      <div className="mt-3 grid items-start gap-3 lg:grid-cols-2">
        <Panel>
          <SectionTitle>Quick actions</SectionTitle>
          <div className="flex flex-wrap gap-2">
            <LinkButton href="/__mockr/ui/console">Send a request</LinkButton>
            <LinkButton href="/__mockr/ui/settings">Latency &amp; faults</LinkButton>
            <LinkButton href="/__mockr/ui/scenarios">Scenarios</LinkButton>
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

        <Panel>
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
      </div>
    </Page>
  );
}
