import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, formatDelay, pretty, type TempScenarioList } from '../api.js';
import { useToast } from '../components/toast.js';
import { Badge, Button, Code, Panel, SectionTitle, Verb, statusTone } from '../components/ui.js';

const createExample = (origin: string) => `curl -X POST ${origin}/__mockr/temp-scenarios \\
  -H 'Content-Type: application/json' \\
  -d '{"name":"no users","source":"agent","match":{"method":"GET","path":"/api/users"},"response":{"status":200,"body":[]}}'`;

function formatCreatedAt(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function TempScenariosPanel() {
  const toast = useToast();
  const [state, setState] = useState<TempScenarioList | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api.tempScenarios());
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const scenarios = state?.scenarios ?? [];
  const enabledCount = scenarios.filter((scenario) => scenario.enabled).length;
  const newestFirst = [...scenarios].reverse();

  const toggle = async (id: string, name: string, enabled: boolean) => {
    if (await toast.run(() => api.setTempScenarioEnabled(id, enabled), `${enabled ? 'Enabled' : 'Disabled'} '${name}'`)) {
      await load();
    }
  };

  const remove = async (id: string, name: string) => {
    if (await toast.run(() => api.deleteTempScenario(id), `Deleted '${name}'`)) {
      if (openId === id) setOpenId(null);
      await load();
    }
  };

  const clearAll = async () => {
    if (await toast.run(() => api.clearTempScenarios(), 'All temp scenarios deleted')) {
      setOpenId(null);
      await load();
    }
  };

  return (
    <Panel>
      <SectionTitle
        right={
          <div className="flex gap-1.5">
            <Button onClick={() => void load()}>Refresh</Button>
            {scenarios.length > 0 ? (
              <Button variant="danger" onClick={() => void clearAll()}>
                Delete all
              </Button>
            ) : null}
          </div>
        }
      >
        {`Temporary scenarios (${scenarios.length}, ${enabledCount} enabled)`}
      </SectionTitle>
      <p className="text-muted">
        Created at runtime over <code className="font-mono">/__mockr/temp-scenarios</code>, not in your config. An
        enabled one answers its method + path ahead of every endpoint and the proxy; the newest match wins.
        {state?.file ? (
          <>
            {' '}
            Kept in <code className="font-mono">{state.file}</code>.
          </>
        ) : null}
      </p>
      {scenarios.length === 0 ? (
        <>
          <p className="text-muted">None yet. Create one in a single call:</p>
          <Code>{createExample(location.origin)}</Code>
        </>
      ) : (
        <table className="w-full table-fixed border-collapse">
          <colgroup>
            <col className="w-[3.5rem]" />
            <col />
            <col />
            <col className="w-[4.5rem]" />
            <col className="w-[11rem]" />
            <col className="w-[9.5rem]" />
          </colgroup>
          <thead>
            <tr className="text-left text-[11px] tracking-[0.06em] text-muted uppercase">
              <th className="border-b border-line px-2 py-1.5 font-semibold">On</th>
              <th className="border-b border-line px-2 py-1.5 font-semibold">Name</th>
              <th className="border-b border-line px-2 py-1.5 font-semibold">Match</th>
              <th className="border-b border-line px-2 py-1.5 font-semibold">Status</th>
              <th className="border-b border-line px-2 py-1.5 font-semibold">Created</th>
              <th className="border-b border-line px-2 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {newestFirst.map((scenario) => (
              <Fragment key={scenario.id}>
                <tr className={scenario.enabled ? '' : 'opacity-60'}>
                  <td className="border-b border-line px-2 py-1.5 align-middle">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`Enable ${scenario.name}`}
                      checked={scenario.enabled}
                      onChange={(event) => void toggle(scenario.id, scenario.name, event.target.checked)}
                    />
                  </td>
                  <td className="border-b border-line px-2 py-1.5 align-middle">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{scenario.name}</span>
                      <Badge>{scenario.source}</Badge>
                      {scenario.response.delay !== undefined ? (
                        <Badge tone="warn">{formatDelay(scenario.response.delay)}</Badge>
                      ) : null}
                    </div>
                    {scenario.description ? <div className="text-xs text-muted">{scenario.description}</div> : null}
                  </td>
                  <td className="border-b border-line px-2 py-1.5 align-middle">
                    <div className="flex items-center gap-1.5">
                      <Verb verb={scenario.match.method} />
                      <span className="font-mono text-[12.5px] break-all">{scenario.match.path}</span>
                    </div>
                  </td>
                  <td
                    className={`border-b border-line px-2 py-1.5 align-middle font-mono font-semibold ${statusTone(
                      scenario.response.status,
                    )}`}
                  >
                    {scenario.response.status}
                  </td>
                  <td className="border-b border-line px-2 py-1.5 align-middle text-xs text-muted">
                    {formatCreatedAt(scenario.createdAt)}
                  </td>
                  <td className="border-b border-line px-2 py-1.5 align-middle">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        title={`Show the response of ${scenario.name}`}
                        onClick={() => setOpenId(openId === scenario.id ? null : scenario.id)}
                      >
                        {openId === scenario.id ? 'Hide' : 'Body'}
                      </Button>
                      <Button
                        variant="danger"
                        title={`Delete ${scenario.name}`}
                        onClick={() => void remove(scenario.id, scenario.name)}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
                {openId === scenario.id ? (
                  <tr>
                    <td colSpan={6} className="border-b border-line px-2 py-2">
                      <div className="mb-1 text-xs text-muted">
                        id <code className="font-mono">{scenario.id}</code>
                        {scenario.response.headers
                          ? ` · headers ${Object.entries(scenario.response.headers)
                              .map(([key, value]) => `${key}: ${value}`)
                              .join(', ')}`
                          : ''}
                      </div>
                      <Code>{scenario.response.body === undefined ? '(no body)' : pretty(scenario.response.body)}</Code>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
