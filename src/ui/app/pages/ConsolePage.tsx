import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, pretty, type OpenApiOperation } from '../api.js';
import { sampleFrom } from '../sample.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import {
  AutoTextarea,
  Badge,
  Button,
  Empty,
  Field,
  Panel,
  SectionTitle,
  Segmented,
  TextInput,
  Verb,
  statusTone,
} from '../components/ui.js';

/**
 * Console — send a request to any served operation. Every field is generated
 * from the live OpenAPI export (`/__mockr/openapi.json`), so the form cannot
 * drift from the surface mockr actually serves.
 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
type Method = (typeof METHODS)[number];
const BODY_METHODS = new Set<Method>(['POST', 'PUT', 'PATCH']);
const HISTORY_KEY = 'mockr.console.history';

interface Operation {
  path: string;
  method: Method;
  op: OpenApiOperation;
}

interface HistoryEntry {
  method: Method;
  path: string;
  status: number;
  at: number;
  body?: string;
  headers?: string;
}

interface ResponseView {
  status: number;
  statusText: string;
  elapsedMs: number;
  size: number;
  headers: string;
  body: string;
}

function groupOf(op: Operation): string {
  return op.op.tags?.[0] ?? 'ungrouped';
}

function readHistory(): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as HistoryEntry[];
  } catch {
    return [];
  }
}

function writeHistory(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, 20)));
  } catch {
    /* private mode — history is a convenience, never a requirement */
  }
}

export function ConsolePage() {
  const toast = useToast();
  const [operations, setOperations] = useState<Operation[]>([]);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [selected, setSelected] = useState<Operation | null>(null);
  const [method, setMethod] = useState<Method>('GET');
  const [path, setPath] = useState('');
  const [pathParams, setPathParams] = useState<Array<{ name: string; value: string }>>([]);
  const [queryRows, setQueryRows] = useState<Array<{ name: string; value: string; required?: boolean }>>([
    { name: '', value: '' },
  ]);
  const [headers, setHeaders] = useState('Content-Type: application/json');
  const [body, setBody] = useState('');
  const [response, setResponse] = useState<ResponseView | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const searchRef = useRef<HTMLDivElement>(null);

  const applyOperation = useCallback((op: Operation) => {
    setSelected(op);
    setMethod(op.method);
    setPath(op.path);

    const declared = op.op.parameters ?? [];
    const inPath = declared.filter((param) => param.in === 'path');
    const names = new Set(inPath.map((param) => param.name));
    for (const raw of op.path.match(/{([^}]+)}/g) ?? []) {
      const name = raw.slice(1, -1);
      if (!names.has(name)) inPath.push({ name, in: 'path', schema: { type: 'string' } });
    }
    setPathParams(inPath.map((param) => ({ name: param.name, value: String(sampleFrom(param.schema)) })));

    const inQuery = declared.filter((param) => param.in === 'query');
    setQueryRows([
      ...inQuery.map((param) => ({
        name: param.name,
        value: String(sampleFrom(param.schema)),
        required: param.required,
      })),
      { name: '', value: '' },
    ]);

    const schema = op.op.requestBody?.content?.['application/json']?.schema;
    setBody(BODY_METHODS.has(op.method) ? pretty(sampleFrom(schema ?? { type: 'object' })) : '');
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const doc = await api.openApi();
        const collected: Operation[] = [];
        for (const [opPath, verbs] of Object.entries(doc.paths ?? {})) {
          for (const [verb, op] of Object.entries(verbs)) {
            collected.push({ path: opPath, method: verb.toUpperCase() as Method, op });
          }
        }
        collected.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
        if (cancelled) return;
        setOperations(collected);

        const params = new URLSearchParams(location.search);
        const wantedPath = params.get('path');
        const wantedMethod = (params.get('method') ?? 'GET').toUpperCase();
        const openApiPath = wantedPath?.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
        const start =
          collected.find((op) => op.path === openApiPath && op.method === wantedMethod) ?? collected[0];
        if (start) applyOperation(start);
        else if (wantedPath) {
          setPath(wantedPath);
          setMethod(wantedMethod as Method);
        }
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error');
      }
    })();
    setHistory(readHistory());
    return () => {
      cancelled = true;
    };
  }, [applyOperation, toast]);

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const op of operations) counts.set(groupOf(op), (counts.get(groupOf(op)) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [operations]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return operations.filter((op) => {
      if (group && groupOf(op) !== group) return false;
      return !needle || `${op.method} ${op.path}`.toLowerCase().includes(needle);
    });
  }, [operations, search, group]);

  const buildRequest = () => {
    let requestPath = path;
    for (const param of pathParams) {
      requestPath = requestPath
        .split(`{${param.name}}`)
        .join(encodeURIComponent(param.value))
        .split(`:${param.name}`)
        .join(encodeURIComponent(param.value));
    }
    const search = queryRows
      .filter((row) => row.name.trim() !== '')
      .map((row) => `${encodeURIComponent(row.name.trim())}=${encodeURIComponent(row.value)}`);
    if (search.length > 0) requestPath += `${requestPath.includes('?') ? '&' : '?'}${search.join('&')}`;

    const headerMap: Record<string, string> = {};
    for (const line of headers.split('\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) headerMap[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }

    return {
      method,
      path: requestPath,
      headers: headerMap,
      body: BODY_METHODS.has(method) && body.trim() !== '' ? body : undefined,
    };
  };

  const send = useCallback(async () => {
    const request = buildRequest();
    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(request.path, { method: request.method, headers: request.headers, body: request.body });
    } catch (error) {
      toast.push(`Request failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return;
    }
    const text = await res.text();
    const headerLines: string[] = [];
    res.headers.forEach((value, name) => headerLines.push(`${name}: ${value}`));

    setResponse({
      status: res.status,
      statusText: res.statusText,
      elapsedMs: Math.round(performance.now() - started),
      size: text.length,
      headers: headerLines.join('\n'),
      body: pretty(text),
    });

    const entries = [
      { method: request.method, path: request.path, status: res.status, at: Date.now(), body: request.body, headers },
      ...readHistory(),
    ];
    writeHistory(entries);
    setHistory(entries.slice(0, 20));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, headers, method, path, pathParams, queryRows, toast]);

  // ⌘/Ctrl+Enter sends from anywhere on the page; `/` focuses the filter.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void send();
      }
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchRef.current?.querySelector('input')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [send]);

  const toCurl = () => {
    const request = buildRequest();
    const parts = [`curl -X ${request.method} '${location.origin}${request.path}'`];
    for (const [name, value] of Object.entries(request.headers)) parts.push(`-H '${name}: ${value}'`);
    if (request.body) parts.push(`-d '${request.body.replace(/'/g, "'\\''")}'`);
    return parts.join(' \\\n  ');
  };

  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.push('Copied', 'ok'),
      () => toast.push('Copy failed', 'error'),
    );
  };

  return (
    <Page
      href="/__mockr/ui/console"
      title="Console"
      subtitle="Send a request to any served operation. Fields are generated from the live OpenAPI export."
    >
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Panel>
          <Field
            label={
              <>
                Operation{' '}
                <span className="text-muted">
                  ({visible.length}
                  {visible.length !== operations.length ? ` of ${operations.length}` : ''})
                </span>
              </>
            }
          >
            <div ref={searchRef}>
              <TextInput
                value={search}
                onChange={setSearch}
                placeholder="Filter operations — path or verb  (press /)"
              />
            </div>
          </Field>

          {groupCounts.length > 1 ? (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Group</span>
              <Segmented
                mono={false}
                wrap
                value={group}
                onChange={setGroup}
                options={[
                  { value: '', label: `all (${operations.length})` },
                  ...groupCounts.map(([name, count]) => ({ value: name, label: `${name} (${count})` })),
                ]}
              />
            </div>
          ) : null}

          <div className="max-h-60 overflow-auto rounded-lg border border-line bg-ground">
            {visible.length === 0 ? (
              <Empty>No operation matches{group ? ` in ${group}` : ''} — type a path below instead.</Empty>
            ) : (
              visible.map((op) => {
                const current = selected?.path === op.path && selected?.method === op.method;
                return (
                  <button
                    key={`${op.method} ${op.path}`}
                    type="button"
                    onClick={() => applyOperation(op)}
                    className={`flex w-full items-center gap-2 border-b border-line px-2 py-1.5 text-left last:border-b-0 hover:bg-accent-soft ${
                      current ? 'bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]' : ''
                    }`}
                  >
                    <Verb verb={op.method} />
                    <span className="font-mono text-[12.5px] break-all">{op.path}</span>
                    {current ? (
                      <span className="ml-auto">
                        <Badge tone="ok">current</Badge>
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          <div className="mt-3 mb-2 flex flex-wrap items-center gap-2">
            <Segmented
              value={method}
              onChange={setMethod}
              options={METHODS.map((name) => ({ value: name, label: name }))}
            />
            {selected?.op.requestBody ? (
              <span className="ml-auto text-xs text-muted">fields generated from the endpoint schema</span>
            ) : null}
          </div>

          <div className="mb-2">
            <TextInput value={path} onChange={setPath} mono placeholder="/api/todos" />
          </div>

          {pathParams.length > 0 ? (
            <>
              <SectionTitle>Path params</SectionTitle>
              {pathParams.map((param, index) => (
                <Field key={param.name} label={param.name}>
                  <TextInput
                    value={param.value}
                    onChange={(value) =>
                      setPathParams((rows) => rows.map((row, i) => (i === index ? { ...row, value } : row)))
                    }
                  />
                </Field>
              ))}
            </>
          ) : null}

          <SectionTitle>Query params</SectionTitle>
          {queryRows.map((row, index) => (
            <div key={index} className="mb-1.5 flex items-center gap-2">
              <TextInput
                value={row.name}
                placeholder="name"
                onChange={(value) => {
                  setQueryRows((rows) => {
                    const next = rows.map((existing, i) => (i === index ? { ...existing, name: value } : existing));
                    // Typing in the last row grows another, spreadsheet style.
                    if (index === rows.length - 1 && value.trim() !== '') next.push({ name: '', value: '' });
                    return next;
                  });
                }}
              />
              <TextInput
                value={row.value}
                placeholder="value"
                onChange={(value) =>
                  setQueryRows((rows) => rows.map((existing, i) => (i === index ? { ...existing, value } : existing)))
                }
              />
              {row.required ? <Badge tone="warn">required</Badge> : null}
            </div>
          ))}

          <div className="mt-2">
            <Field label={<>Headers — one <code className="font-mono">Name: value</code> per line</>}>
              <AutoTextarea value={headers} onChange={setHeaders} minRows={2} />
            </Field>
          </div>

          {BODY_METHODS.has(method) ? (
            <Field label="Body" hint="(generated from the endpoint schema — edit freely)">
              <AutoTextarea value={body} onChange={setBody} minRows={4} />
            </Field>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void send()}>
              Send <span className="text-[11px] opacity-70">⌘↵</span>
            </Button>
            <Button onClick={() => selected && applyOperation(selected)}>Regenerate fields</Button>
            <Button onClick={() => copy(toCurl())}>Copy as curl</Button>
          </div>
        </Panel>

        <div className="grid gap-3">
          <Panel>
            <SectionTitle
              right={
                response ? (
                  <span className="font-mono text-xs text-muted">
                    <span className={statusTone(response.status)}>
                      {response.status} {response.statusText}
                    </span>{' '}
                    · {response.elapsedMs}ms · {response.size} B
                  </span>
                ) : undefined
              }
            >
              Response
            </SectionTitle>
            {response === null ? (
              <Empty>Nothing sent yet.</Empty>
            ) : (
              <>
                <div className="mb-2">
                  <Button onClick={() => copy(response.body)}>Copy body</Button>
                </div>
                <pre className="max-h-96 overflow-auto rounded-lg bg-ground p-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">
                  {response.body}
                </pre>
                <details className="mt-2">
                  <summary className="cursor-pointer text-muted">Response headers</summary>
                  <pre className="mt-1 overflow-auto rounded-lg bg-ground p-2 font-mono text-[12.5px]">
                    {response.headers}
                  </pre>
                </details>
              </>
            )}
          </Panel>

          <Panel>
            <SectionTitle
              right={
                <Button
                  onClick={() => {
                    writeHistory([]);
                    setHistory([]);
                  }}
                >
                  Clear
                </Button>
              }
            >
              History
            </SectionTitle>
            {history.length === 0 ? (
              <Empty>No requests yet.</Empty>
            ) : (
              <table className="w-full table-fixed border-collapse">
                <colgroup>
                  <col className="w-[4.5rem]" />
                  <col />
                  <col className="w-[3.5rem]" />
                </colgroup>
                <tbody>
                  {history.map((entry, index) => (
                    <tr
                      key={`${entry.at}-${index}`}
                      onClick={() => {
                        setMethod(entry.method);
                        setPath(entry.path);
                        setHeaders(entry.headers ?? headers);
                        setBody(entry.body ?? '');
                        setPathParams([]);
                        setQueryRows([{ name: '', value: '' }]);
                      }}
                      className="cursor-pointer hover:bg-accent-soft"
                    >
                      <td className="border-b border-line px-2 py-1">
                        <Verb verb={entry.method} />
                      </td>
                      <td className="border-b border-line px-2 py-1 font-mono text-[12.5px] break-all">{entry.path}</td>
                      <td className={`border-b border-line px-2 py-1 ${statusTone(entry.status)}`}>{entry.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </div>
      </div>
    </Page>
  );
}
