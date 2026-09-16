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

async function serve(extra?: Record<string, unknown>) {
  const defs = mockGroup<{
    '/api/todos': { id: string }[];
    '/api/login': unknown;
    '/api/projects/:projectId/items/': { id: string }[];
  }>()
    .data('/api/todos', [{ id: '1' }])
    .post('/api/login', { fn: () => ({ body: {} }) })
    .data('/api/projects/:projectId/items/', () => [{ id: '1' }])
    .done();
  const server = await mockr({ endpoints: defs as never, ...extra });
  open.push(server);
  return server;
}

const get = async (server: { url: string }, path: string) => {
  const res = await fetch(`${server.url}${path}`);
  return { res, body: await res.text() };
};

const PAGES = ['/__mockr/', '/__mockr/ui/routes', '/__mockr/ui/scenarios', '/__mockr/ui/settings'];

describe('control panel shell', () => {
  it('serves the app shell on every page route', async () => {
    const server = await serve();
    for (const path of PAGES) {
      const { res, body } = await get(server, path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toMatch(/text\/html/);
      expect(body, path).toMatch(/<!doctype html>/i);
      expect(body, path).toContain('<div id="root">');
      expect(body, path).toContain('/__mockr/ui/app.js');
      expect(body, path).toContain('/__mockr/ui/app.css');
    }
  });

  it('serves the app at /__mockr without a trailing slash', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr')).res.status).toBe(200);
  });

  it('names the page in the title so a browser tab is readable before hydration', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr/ui/routes')).body).toContain('<title>mockr — Routes</title>');
  });

  it('404s an unknown ui page', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr/ui/nope')).res.status).toBe(404);
  });

  it('404s the pages that were removed, rather than serving an empty shell', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr/ui/console')).res.status).toBe(404);
    expect((await get(server, '/__mockr/ui/traffic')).res.status).toBe(404);
  });

  it('serves the bundled script and stylesheet', async () => {
    const server = await serve();

    const js = await fetch(`${server.url}/__mockr/ui/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect((await js.text()).length).toBeGreaterThan(1000);

    const css = await fetch(`${server.url}/__mockr/ui/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toMatch(/text\/css/);
    expect((await css.text()).length).toBeGreaterThan(500);
  });

  it('revalidates assets with an ETag so a page nav does not re-download the bundle', async () => {
    const server = await serve();

    const first = await fetch(`${server.url}/__mockr/ui/app.js`);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[a-f0-9]+"$/);

    const second = await fetch(`${server.url}/__mockr/ui/app.js`, { headers: { 'If-None-Match': etag! } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe('');
  });

  it('gzips assets for clients that accept it', async () => {
    const server = await serve();
    const res = await fetch(`${server.url}/__mockr/ui/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    // fetch decompresses transparently, so the body is still the bundle.
    expect((await res.text()).length).toBeGreaterThan(1000);
  });

  it('never logs UI page views or asset fetches in the request log', async () => {
    const server = await serve();
    await get(server, '/__mockr/ui/routes');
    await fetch(`${server.url}/__mockr/ui/app.js`);
    const log = await (await fetch(`${server.url}/__mockr/requests`)).json() as { entries: unknown[] };
    expect(log.entries).toEqual([]);
  });
});

describe('GET /__mockr/state', () => {
  it('lists the configured scenarios so the UI can render the switcher', async () => {
    const defs = mockGroup<{ '/api/todos': { id: string }[] }>().data('/api/todos', [{ id: '1' }]).done();
    const server = await mockr({
      endpoints: defs as never,
      scenarios: {
        empty: (s) => { s.endpoint('/api/todos').clear(); },
        crowded: (s) => { s.endpoint('/api/todos').insert({ id: '2' } as never); },
      },
    });
    open.push(server);

    const state = await (await fetch(`${server.url}/__mockr/state`)).json() as {
      scenarios: string[];
      activeScenario: string | null;
    };
    expect(state.scenarios.sort()).toEqual(['crowded', 'empty']);
    expect(state.activeScenario).toBeNull();

    await fetch(`${server.url}/__mockr/scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'empty' }),
    });
    const after = await (await fetch(`${server.url}/__mockr/state`)).json() as { activeScenario: string | null };
    expect(after.activeScenario).toBe('empty');
  });
});
