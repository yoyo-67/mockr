import { describe, it, expect, afterEach } from 'vitest';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';

type Endpoints = { '/api/users': { id: number; name: string }[] };

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  while (open.length) {
    const s = open.pop()!;
    try { await s.close(); } catch { /* already closed */ }
  }
});

function groupWithScenarios() {
  return mockGroup<Endpoints>()
    .data('/api/users', [{ id: 1, name: 'Alice' }])
    .get('/api/users', {
      fn: (_req, ctx) => ctx.endpoint('/api/users').data,
      scenarios: {
        empty: () => [],
        down: (_req, ctx) => ctx.error(503, 'Service temporarily unavailable'),
      },
    })
    .done();
}

async function serve() {
  const server = await mockr({ endpoints: groupWithScenarios() as never });
  open.push(server);
  return server;
}

const pin = (url: string, name: string | null) =>
  fetch(`${url}/__mockr/request-scenario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

describe('per-endpoint scenario names are discoverable', () => {
  it('records the declared names on the handler spec', () => {
    const [def] = groupWithScenarios() as unknown as Array<{
      methods: Record<string, { scenarioNames?: string[] }>;
    }>;
    expect(def.methods.GET.scenarioNames).toEqual(['empty', 'down']);
  });

  it('lists them on the scenarios page, under their endpoint', async () => {
    const server = await serve();
    const html = await (await fetch(`${server.url}/__mockr/ui/scenarios`)).text();
    expect(html).toContain('data-scenario-url="/api/users"');
    expect(html).toContain('data-scenario-name="empty"');
    expect(html).toContain('data-scenario-name="down"');
  });

  it('omits the section when no endpoint declares scenarios', async () => {
    const server = await mockr({ endpoints: [{ url: '/api/ping', data: {} }] });
    open.push(server);
    const html = await (await fetch(`${server.url}/__mockr/ui/scenarios`)).text();
    expect(html).not.toContain('data-scenario-url=');
  });
});

describe('POST /__mockr/request-scenario pins a scenario server-wide', () => {
  it('serves the pinned scenario for requests carrying no header', async () => {
    const server = await serve();
    expect(await (await fetch(`${server.url}/api/users`)).json()).toHaveLength(1);

    const res = await pin(server.url, 'empty');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ requestScenario: 'empty' });

    expect(await (await fetch(`${server.url}/api/users`)).json()).toEqual([]);
  });

  it('reaches every request until unpinned, including error scenarios', async () => {
    const server = await serve();
    await pin(server.url, 'down');
    expect((await fetch(`${server.url}/api/users`)).status).toBe(503);
    expect((await fetch(`${server.url}/api/users`)).status).toBe(503);

    await pin(server.url, null);
    const res = await fetch(`${server.url}/api/users`);
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  it('lets an explicit per-request header override the pin', async () => {
    const server = await serve();
    await pin(server.url, 'empty');

    const res = await fetch(`${server.url}/api/users`, { headers: { 'x-mockr-scenario': 'down' } });
    expect(res.status).toBe(503);
  });

  it('lets an explicit query param override the pin', async () => {
    const server = await serve();
    await pin(server.url, 'empty');

    const res = await fetch(`${server.url}/api/users?_scenario=down`);
    expect(res.status).toBe(503);
  });

  it('marks the global pin selected on the scenarios page', async () => {
    const server = await serve();
    await pin(server.url, 'empty');
    const html = await (await fetch(`${server.url}/__mockr/ui/scenarios`)).text();
    expect(html).toContain(
      '<button type="button" class="scenario active" data-scenario-global="1" data-scenario-name="empty">empty</button>',
    );
  });

  it('rejects a name no endpoint declares', async () => {
    const server = await serve();
    const res = await pin(server.url, 'nope');
    expect(res.status).toBe(400);
  });
});

describe('config-level scenarios stay independent', () => {
  it('keeps its own section and its own switch route', async () => {
    const server = await mockr<Endpoints>({
      endpoints: groupWithScenarios(),
      scenarios: { wiped: (s) => { s.endpoint('/api/users').clear(); } },
    });
    open.push(server);

    const html = await (await fetch(`${server.url}/__mockr/ui/scenarios`)).text();
    expect(html).toContain('data-scenario="wiped"');
    expect(html).toContain('data-scenario-url="/api/users"');

    await fetch(`${server.url}/__mockr/scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'wiped' }),
    });
    expect(await (await fetch(`${server.url}/api/users`)).json()).toEqual([]);
  });
});
