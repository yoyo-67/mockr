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

const PAGES = ['/__mockr/', '/__mockr/ui/routes', '/__mockr/ui/console', '/__mockr/ui/traffic', '/__mockr/ui/scenarios', '/__mockr/ui/settings'];

describe('multi-page UI', () => {
  it('serves every page as HTML', async () => {
    const server = await serve();
    for (const path of PAGES) {
      const { res, body } = await get(server, path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toMatch(/text\/html/);
      expect(body, path).toMatch(/<!doctype html>/i);
    }
  });

  it('puts the same nav on every page, linking each section', async () => {
    const server = await serve();
    for (const path of PAGES) {
      const { body } = await get(server, path);
      expect(body, path).toContain('href="/__mockr/"');
      expect(body, path).toContain('href="/__mockr/ui/routes"');
      expect(body, path).toContain('href="/__mockr/ui/console"');
      expect(body, path).toContain('href="/__mockr/ui/traffic"');
      expect(body, path).toContain('href="/__mockr/ui/scenarios"');
      expect(body, path).toContain('href="/__mockr/ui/settings"');
    }
  });

  it('marks the current page in the nav', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/routes');
    expect(body).toMatch(/class="nav-link current"[^>]*href="\/__mockr\/ui\/routes"|href="\/__mockr\/ui\/routes"[^>]*class="nav-link current"/);
  });

  it('serves the overview at /__mockr without a trailing slash', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr')).res.status).toBe(200);
  });

  it('404s an unknown ui page', async () => {
    const server = await serve();
    expect((await get(server, '/__mockr/ui/nope')).res.status).toBe(404);
  });

  it('overview summarises the server and links the raw control APIs', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/');
    expect(body).toContain('data-page="overview"');
    expect(body).toContain('href="/__mockr/openapi.json"');
    expect(body).toContain('href="/__mockr/swagger"');
  });

  it('routes page ships the endpoint table shell and its API wiring', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/routes');
    expect(body).toContain('data-page="routes"');
    expect(body).toContain('/__mockr/endpoints');
    expect(body).toContain('data-role="route-search"');
    expect(body).toContain('data-role="route-list"');
  });

  it('collapses a full CRUD verb set into one badge so the route stays readable', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/');
    // /api/todos is a data endpoint: GET+POST+PUT+PATCH+DELETE — five badges would
    // overrun the column, so the row shows a single CRUD badge instead.
    expect(body).toContain('>CRUD<');
    expect(body).not.toContain('<span class="verb patch">PATCH</span>');
  });

  it('picks operations with a searchable list, not a native select', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/console');
    expect(body).toContain('data-role="operation-search"');
    expect(body).toContain('data-role="operation-list"');
    expect(body).toContain('data-role="method-picker"');
    expect(body).not.toContain('<select data-role="operation">');
    expect(body).not.toContain('<select data-role="method"');
  });

  it('console page builds its form from the live OpenAPI export', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/console');
    expect(body).toContain('data-page="console"');
    expect(body).toContain('/__mockr/openapi.json');
    expect(body).toContain('data-role="operation"');
    expect(body).toContain('data-role="send"');
    expect(body).toContain('data-role="body"');
  });

  it('console page can filter operations by group', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/console');
    expect(body).toContain('data-role="group-filter"');
  });

  it('traffic page subscribes to the request-log stream', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/traffic');
    expect(body).toContain('data-page="traffic"');
    expect(body).toContain('/__mockr/requests/stream');
    expect(body).toContain('EventSource');
  });

  it('settings page exposes global delay, fault, proxy target and reset', async () => {
    const server = await serve();
    const { body } = await get(server, '/__mockr/ui/settings');
    expect(body).toContain('data-page="settings"');
    expect(body).toContain('data-role="global-delay"');
    expect(body).toContain('data-role="global-fault"');
    expect(body).toContain('data-role="proxy-target"');
    expect(body).toContain('/__mockr/reset');
  });

  it('scenarios page renders the configured scenarios server-side', async () => {
    const defs = mockGroup<{ '/api/todos': { id: string }[] }>().data('/api/todos', [{ id: '1' }]).done();
    const server = await mockr({
      endpoints: defs as never,
      scenarios: {
        empty: (s) => { s.endpoint('/api/todos').clear(); },
        crowded: (s) => { s.endpoint('/api/todos').insert({ id: '2' } as never); },
      },
    });
    open.push(server);
    const { body } = await get(server, '/__mockr/ui/scenarios');
    expect(body).toContain('data-page="scenarios"');
    expect(body).toContain('data-scenario="empty"');
    expect(body).toContain('data-scenario="crowded"');
  });

  it('keeps the scenario switcher working from its own page', async () => {
    const defs = mockGroup<{ '/api/todos': { id: string }[] }>().data('/api/todos', [{ id: '1' }]).done();
    const server = await mockr({
      endpoints: defs as never,
      scenarios: { empty: (s) => { s.endpoint('/api/todos').clear(); } },
    });
    open.push(server);
    await fetch(`${server.url}/__mockr/scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'empty' }),
    });
    const { body } = await get(server, '/__mockr/ui/scenarios');
    expect(body).toContain('class="scenario active" data-scenario="empty"');
  });

  it('never logs UI page views in the request log', async () => {
    const server = await serve();
    await get(server, '/__mockr/ui/routes');
    const log = await (await fetch(`${server.url}/__mockr/requests`)).json() as { entries: unknown[] };
    expect(log.entries).toEqual([]);
  });
});
