import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  delayToInput,
  formatFault,
  parseDelayInput,
  pretty,
  type Endpoint,
  type Fault,
  type StoreState,
} from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import {
  AutoTextarea,
  Badge,
  Button,
  Empty,
  LinkButton,
  Panel,
  Segmented,
  TextInput,
  Verbs,
} from '../components/ui.js';

/**
 * Routes — the live registry with the switches that change how each endpoint
 * responds right now: enable/disable, delay, fault injection, and its store.
 */

type FaultChoice = '' | '500' | '503' | '429' | 'flaky';

const FAULT_OPTIONS: Array<{ value: FaultChoice; label: string; title: string }> = [
  { value: '', label: 'off', title: 'No fault' },
  { value: '500', label: '500', title: 'Always fail with 500' },
  { value: '503', label: '503', title: 'Always fail with 503' },
  { value: '429', label: '429', title: 'Always fail with 429' },
  { value: 'flaky', label: '30%', title: 'Fail 30% of requests with 500' },
];

function faultChoiceOf(fault: Fault | null): FaultChoice {
  if (!fault) return '';
  if (fault.rate === 1) return String(fault.status ?? 500) as FaultChoice;
  return 'flaky';
}

function faultFor(choice: FaultChoice): Fault | null {
  if (choice === '') return null;
  if (choice === 'flaky') return { rate: 0.3, status: 500 };
  return { rate: 1, status: Number(choice) };
}

/** `:param` filled in so the link is followable; the label keeps the pattern. */
function followable(url: string): string {
  return url.replace(/:([A-Za-z0-9_]+)/g, '$1').replace(/\*+/g, '_');
}

export function RoutesPage() {
  const toast = useToast();
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [filter, setFilter] = useState('');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [editing, setEditing] = useState<{ store: StoreState; text: string } | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setEndpoints(await api.endpoints());
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  // `/` focuses the filter, the way every dev tool does it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchRef.current?.querySelector('input')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const visible = endpoints.filter((ep) => {
      if (onlyEnabled && !ep.enabled) return false;
      if (!needle) return true;
      return `${ep.url} ${ep.group} ${ep.verbs.join(' ')} ${ep.type}`.toLowerCase().includes(needle);
    });
    const byGroup = new Map<string, Endpoint[]>();
    for (const ep of visible) {
      const bucket = byGroup.get(ep.group);
      if (bucket) bucket.push(ep);
      else byGroup.set(ep.group, [ep]);
    }
    return [...byGroup];
  }, [endpoints, filter, onlyEnabled]);

  const setAll = async (enabled: boolean) => {
    for (const ep of endpoints) {
      const ok = await toast.run(() => api.toggleEndpoint(ep.url, enabled));
      if (!ok) break;
    }
    toast.push(enabled ? 'All routes enabled' : 'All routes disabled — everything proxies upstream', 'ok');
    await load();
  };

  const openStore = async (ep: Endpoint) => {
    try {
      const store = await api.store(ep.url);
      setEditing({ store, text: pretty(store.data) });
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const saveStore = async () => {
    if (!editing) return;
    let data: unknown;
    try {
      data = JSON.parse(editing.text);
    } catch (error) {
      toast.push(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return;
    }
    if (await toast.run(() => api.saveStore(editing.store.url, data), 'Store saved')) await load();
  };

  return (
    <Page
      href="/__mockr/ui/routes"
      title="Routes"
      subtitle="Every registered endpoint, with the switches that change how it responds right now."
    >
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div ref={searchRef} className="max-w-[26rem] grow">
            <TextInput
              value={filter}
              onChange={setFilter}
              placeholder="Filter routes — url, group or verb  (press /)"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-muted">
              <input type="checkbox" checked={onlyEnabled} onChange={(e) => setOnlyEnabled(e.target.checked)} />
              enabled only
            </label>
            <Button onClick={() => void load()}>Refresh</Button>
            <Button onClick={() => void setAll(true)}>Enable all</Button>
            <Button variant="danger" onClick={() => void setAll(false)}>
              Disable all
            </Button>
          </div>
        </div>
      </Panel>

      <div className="mt-3 grid gap-3">
        {groups.length === 0 ? (
          <Panel>
            <Empty>No routes match.</Empty>
          </Panel>
        ) : (
          groups.map(([group, rows]) => (
            <Panel key={group}>
              <details open>
                <summary className="cursor-pointer font-semibold">
                  {group} <span className="font-normal text-muted">({rows.length})</span>
                </summary>
                <table className="w-full table-fixed border-collapse">
                  <colgroup>
                    <col className="w-[8.5rem]" />
                    <col />
                    <col className="w-[7.5rem]" />
                    <col className="w-[14.5rem]" />
                    <col className="w-[14rem]" />
                  </colgroup>
                  <thead>
                    <tr className="text-left text-[11px] tracking-[0.06em] text-muted uppercase">
                      <th className="border-b border-line px-2 py-1.5 font-semibold">Verbs</th>
                      <th className="border-b border-line px-2 py-1.5 font-semibold">Route</th>
                      <th className="border-b border-line px-2 py-1.5 font-semibold">Delay</th>
                      <th className="border-b border-line px-2 py-1.5 font-semibold">Fault</th>
                      <th className="border-b border-line px-2 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((ep) => (
                      <RouteRow
                        key={`${ep.method} ${ep.url}`}
                        endpoint={ep}
                        onChanged={load}
                        onEditStore={() => void openStore(ep)}
                      />
                    ))}
                  </tbody>
                </table>
              </details>
            </Panel>
          ))
        )}
      </div>

      {editing ? (
        <Panel className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-[0.07em] text-muted uppercase">
              Store — {editing.store.url}
            </h3>
            <div className="flex gap-2">
              <Button variant="primary" disabled={editing.store.kind === 'partitioned'} onClick={() => void saveStore()}>
                Save store
              </Button>
              <Button onClick={() => setEditing(null)}>Close</Button>
            </div>
          </div>
          <p className="text-muted">
            {editing.store.kind === 'list'
              ? 'List store — edit the JSON array served by this endpoint.'
              : editing.store.kind === 'record'
                ? 'Record store — edit the JSON object served by this endpoint.'
                : editing.store.kind === 'partitioned'
                  ? 'Partitioned store — read-only here, one store per resolved path params.'
                  : 'Static body — edit the JSON served by this endpoint.'}
          </p>
          <AutoTextarea
            value={editing.text}
            minRows={8}
            onChange={(text) => setEditing((current) => (current ? { ...current, text } : current))}
          />
        </Panel>
      ) : null}
    </Page>
  );
}

function RouteRow({
  endpoint,
  onChanged,
  onEditStore,
}: {
  endpoint: Endpoint;
  onChanged: () => Promise<void>;
  onEditStore: () => void;
}) {
  const toast = useToast();
  const [delayText, setDelayText] = useState(delayToInput(endpoint.delay));

  useEffect(() => {
    setDelayText(delayToInput(endpoint.delay));
  }, [endpoint.delay]);

  /** Commits on Enter and on leaving the field, skipping a no-op write. */
  const commitDelay = async () => {
    if (delayText.trim() === delayToInput(endpoint.delay)) return;
    let value;
    try {
      value = parseDelayInput(delayText);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
      return;
    }
    const ok = await toast.run(
      () => api.setEndpointDelay(endpoint.url, value),
      `Delay ${value === null ? 'cleared on' : 'set on'} ${endpoint.url}`,
    );
    if (ok) await onChanged();
  };

  const setFault = async (choice: FaultChoice) => {
    const ok = await toast.run(
      () => api.setEndpointFault(endpoint.url, faultFor(choice)),
      choice === '' ? `Fault cleared on ${endpoint.url}` : `Fault set on ${endpoint.url}`,
    );
    if (ok) await onChanged();
  };

  const toggle = async () => {
    const ok = await toast.run(
      () => api.toggleEndpoint(endpoint.url, !endpoint.enabled),
      `${endpoint.enabled ? 'Disabled' : 'Enabled'} ${endpoint.url}`,
    );
    if (ok) await onChanged();
  };

  return (
    <tr>
      <td className="border-b border-line px-2 py-1.5 align-middle">
        <Verbs verbs={endpoint.verbs} />
      </td>
      <td className="border-b border-line px-2 py-1.5 align-middle">
        <div className="flex flex-wrap items-center gap-1.5">
          <a
            href={followable(endpoint.url)}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[12.5px] break-all text-accent hover:underline"
          >
            {endpoint.url}
          </a>
          <Badge>{endpoint.type}</Badge>
          {endpoint.itemCount === null ? null : <Badge>{endpoint.itemCount} items</Badge>}
          {endpoint.fault ? <Badge tone="warn">fault {formatFault(endpoint.fault)}</Badge> : null}
          {endpoint.enabled ? null : <Badge tone="danger">disabled</Badge>}
        </div>
      </td>
      <td className="border-b border-line px-2 py-1.5 align-middle">
        <TextInput
          value={delayText}
          onChange={setDelayText}
          placeholder="off"
          title='Fixed ms (250) or a jitter window (100-400) — Enter to apply'
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void commitDelay();
            }
          }}
          onBlur={() => void commitDelay()}
        />
      </td>
      <td className="border-b border-line px-2 py-1.5 align-middle">
        <Segmented
          value={faultChoiceOf(endpoint.fault)}
          options={FAULT_OPTIONS}
          onChange={(choice) => void setFault(choice)}
        />
      </td>
      <td className="border-b border-line px-2 py-1.5 align-middle">
        <div className="flex flex-wrap gap-1.5">
          <Button onClick={() => void toggle()}>{endpoint.enabled ? 'Disable' : 'Enable'}</Button>
          {endpoint.type === 'data' || endpoint.type === 'static' ? (
            <Button onClick={onEditStore}>Data</Button>
          ) : null}
          <LinkButton
            href={`/__mockr/ui/console?path=${encodeURIComponent(endpoint.url)}&method=${encodeURIComponent(endpoint.verbs[0] ?? 'GET')}`}
          >
            Try
          </LinkButton>
        </div>
      </td>
    </tr>
  );
}
