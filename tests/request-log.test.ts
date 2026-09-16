import { describe, it, expect, afterEach } from 'vitest';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  while (open.length) {
    const s = open.pop()!;
    try { await s.close(); } catch { /* already closed */ }
  }
});

interface LogEntry {
  id: string;
  time: number;
  method: string;
  path: string;
  status: number;
  source: string;
  durationMs: number;
  endpoint: string | null;
  requestBody?: unknown;
  responseBody?: unknown;
}

async function serve() {
  const defs = mockGroup<{ '/api/todos': { id: string }[] }>()
    .data('/api/todos', [{ id: '1' }])
    .done();
  const server = await mockr({ endpoints: defs as never });
  open.push(server);
  return server;
}

const log = async (url: string, qs = ''): Promise<LogEntry[]> =>
  ((await (await fetch(`${url}/__mockr/requests${qs}`)).json()) as { entries: LogEntry[] }).entries;

describe('request log (/__mockr/requests)', () => {
  it('starts empty', async () => {
    const server = await serve();
    expect(await log(server.url)).toEqual([]);
  });

  it('records a mocked request with method, path, status and source', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos`);
    const [entry] = await log(server.url);
    expect(entry).toMatchObject({
      method: 'GET',
      path: '/api/todos',
      status: 200,
      source: 'mock',
      endpoint: '/api/todos',
    });
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);
    expect(entry.time).toBeGreaterThan(0);
  });

  it('records unmatched requests as 404 with no endpoint', async () => {
    const server = await serve();
    await fetch(`${server.url}/nope`);
    const [entry] = await log(server.url);
    expect(entry).toMatchObject({ path: '/nope', status: 404, source: '404', endpoint: null });
  });

  it('returns newest first', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos`);
    await fetch(`${server.url}/nope`);
    const entries = await log(server.url);
    expect(entries.map((e) => e.path)).toEqual(['/nope', '/api/todos']);
  });

  it('never logs control routes', async () => {
    const server = await serve();
    await fetch(`${server.url}/__mockr/endpoints`);
    await fetch(`${server.url}/__mockr/delay`);
    expect(await log(server.url)).toEqual([]);
  });

  it('keeps the query string on the entry', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos?done=true`);
    const [entry] = await log(server.url);
    expect(entry).toMatchObject({ path: '/api/todos', query: 'done=true' });
  });

  it('captures request and response bodies', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '2', title: 'write tests' }),
    });
    const [entry] = await log(server.url);
    expect(entry.requestBody).toMatchObject({ id: '2', title: 'write tests' });
    expect(JSON.stringify(entry.responseBody)).toContain('write tests');
  });

  it('honours ?limit=', async () => {
    const server = await serve();
    for (let i = 0; i < 5; i++) await fetch(`${server.url}/api/todos`);
    expect(await log(server.url, '?limit=2')).toHaveLength(2);
  });

  it('caps the buffer so a long session cannot grow unbounded', async () => {
    const server = await serve();
    for (let i = 0; i < 230; i++) await fetch(`${server.url}/api/todos`);
    const entries = await log(server.url, '?limit=1000');
    expect(entries.length).toBeLessThanOrEqual(200);
    expect(entries.length).toBeGreaterThan(100);
  });

  it('DELETE clears the log', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos`);
    const res = await fetch(`${server.url}/__mockr/requests`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await log(server.url)).toEqual([]);
  });

  it('streams new entries over SSE', async () => {
    const server = await serve();
    const controller = new AbortController();
    const res = await fetch(`${server.url}/__mockr/requests/stream`, { signal: controller.signal });
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);

    const reader = res.body!.getReader();
    await fetch(`${server.url}/api/todos`);

    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('/api/todos')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    controller.abort();
    expect(text).toContain('data: ');
    expect(text).toContain('/api/todos');
  });
});
