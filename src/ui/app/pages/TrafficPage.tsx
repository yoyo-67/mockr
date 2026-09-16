import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, pretty, type RequestEntry } from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import {
  Badge,
  Button,
  Empty,
  LinkButton,
  Panel,
  SectionTitle,
  Segmented,
  TextInput,
  Verb,
  statusTone,
} from '../components/ui.js';

/**
 * Traffic — the request log, live. Seeded from `/__mockr/requests` and then
 * followed over SSE, so a request appears the moment it is served. Control
 * routes are never logged, so the page does not echo its own polling.
 */

const SOURCES = ['', 'mock', 'proxy', 'fwd', 'fault', '404'] as const;
type Source = (typeof SOURCES)[number];

function clockTime(ms: number): string {
  const date = new Date(ms);
  return `${date.toTimeString().slice(0, 8)}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

export function TrafficPage() {
  const toast = useToast();
  const [entries, setEntries] = useState<RequestEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [source, setSource] = useState<Source>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [connection, setConnection] = useState<'connecting' | 'live' | 'retrying'>('connecting');
  // Paused only freezes the view: arrivals still accumulate here.
  const buffer = useRef<RequestEntry[]>([]);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  const load = useCallback(async () => {
    try {
      const log = await api.requests(200);
      buffer.current = log.entries;
      setEntries(log.entries);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const stream = new EventSource('/__mockr/requests/stream');
    stream.onopen = () => setConnection('live');
    stream.onerror = () => setConnection('retrying');
    stream.onmessage = (event) => {
      let entry: RequestEntry;
      try {
        entry = JSON.parse(event.data) as RequestEntry;
      } catch {
        return; // heartbeat comment
      }
      buffer.current = [entry, ...buffer.current].slice(0, 500);
      if (!pausedRef.current) setEntries(buffer.current);
    };
    return () => stream.close();
  }, []);

  useEffect(() => {
    if (!paused) setEntries(buffer.current);
  }, [paused]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return entries.filter((entry) => {
      if (source && entry.source !== source) return false;
      if (!needle) return true;
      return `${entry.method} ${entry.path} ${entry.query} ${entry.status} ${entry.source}`
        .toLowerCase()
        .includes(needle);
    });
  }, [entries, filter, source]);

  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  return (
    <Page
      href="/__mockr/ui/traffic"
      title="Traffic"
      subtitle="Every request mockr served, live. Mock, proxy, forward, injected fault or miss."
    >
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="max-w-[24rem] grow">
            <TextInput value={filter} onChange={setFilter} placeholder="Filter — path, method or status" />
          </div>
          <Segmented
            mono={false}
            value={source}
            onChange={setSource}
            options={SOURCES.map((name) => ({ value: name, label: name === '' ? 'all' : name }))}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={connection === 'live' ? 'ok' : connection === 'retrying' ? 'danger' : 'neutral'}>
              {connection === 'live' ? 'live' : connection === 'retrying' ? 'reconnecting…' : 'connecting…'}
            </Badge>
            <Button onClick={() => setPaused((value) => !value)}>{paused ? 'Resume' : 'Pause'}</Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (await toast.run(() => api.clearRequests(), 'Request log cleared')) {
                  buffer.current = [];
                  setEntries([]);
                  setSelectedId(null);
                }
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      </Panel>

      <div className="mt-3 grid items-start gap-3 lg:grid-cols-[1.45fr_1fr]">
        <Panel>
          <div className="max-h-[26rem] overflow-auto">
            {visible.length === 0 ? (
              <Empty>{entries.length === 0 ? 'Waiting for traffic…' : 'No requests match.'}</Empty>
            ) : (
              <table className="w-full table-fixed border-collapse">
                <colgroup>
                  <col className="w-[6.5rem]" />
                  <col className="w-[4.5rem]" />
                  <col />
                  <col className="w-[4rem]" />
                  <col className="w-[5rem]" />
                  <col className="w-[7.5rem]" />
                </colgroup>
                <thead>
                  <tr className="text-left text-[11px] tracking-[0.06em] text-muted uppercase">
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Time</th>
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Verb</th>
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Path</th>
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Status</th>
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Source</th>
                    <th className="border-b border-line px-2 py-1.5 font-semibold">Took</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((entry) => (
                    <tr
                      key={entry.id}
                      onClick={() => setSelectedId(entry.id)}
                      className={`cursor-pointer hover:bg-accent-soft ${entry.id === selectedId ? 'bg-accent-soft' : ''}`}
                    >
                      <td className="border-b border-line px-2 py-1.5 font-mono text-muted">{clockTime(entry.time)}</td>
                      <td className="border-b border-line px-2 py-1.5">
                        <Verb verb={entry.method} />
                      </td>
                      <td className="border-b border-line px-2 py-1.5 font-mono text-[12.5px] break-all">
                        {entry.path}
                        {entry.query ? <span className="text-muted">?{entry.query}</span> : null}
                      </td>
                      <td className={`border-b border-line px-2 py-1.5 ${statusTone(entry.status)}`}>{entry.status}</td>
                      <td className="border-b border-line px-2 py-1.5">
                        <Badge>{entry.source}</Badge>
                      </td>
                      <td className="border-b border-line px-2 py-1.5 font-mono text-muted">
                        {entry.durationMs}ms
                        {entry.delayMs === null ? null : (
                          <>
                            {' '}
                            <Badge tone="warn">+{entry.delayMs}ms</Badge>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Panel>

        <Panel>
          <SectionTitle
            right={
              selected ? (
                <LinkButton
                  href={`/__mockr/ui/console?path=${encodeURIComponent(selected.endpoint ?? selected.path)}&method=${selected.method}`}
                >
                  Open in console
                </LinkButton>
              ) : undefined
            }
          >
            Request detail
          </SectionTitle>
          {selected === null ? (
            <Empty>Pick a request.</Empty>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Verb verb={selected.method} />
                <span className="font-mono text-[12.5px] break-all">{selected.path}</span>
              </div>
              <p className="font-mono text-xs text-muted">
                {selected.status} · {selected.durationMs}ms
                {selected.delayMs === null ? '' : ` · delay ${selected.delayMs}ms`} · {selected.source}
                {selected.endpoint ? ` · ${selected.endpoint}` : ''}
              </p>
              {selected.requestBody === undefined || selected.requestBody === null ? null : (
                <>
                  <SectionTitle>Request body</SectionTitle>
                  <pre className="max-h-64 overflow-auto rounded-lg bg-ground p-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">
                    {pretty(selected.requestBody)}
                  </pre>
                </>
              )}
              <SectionTitle>Response body</SectionTitle>
              <pre className="max-h-64 overflow-auto rounded-lg bg-ground p-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">
                {pretty(selected.responseBody)}
              </pre>
            </>
          )}
        </Panel>
      </div>
    </Page>
  );
}
