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
  const defs = mockGroup<{ '/api/todos': { id: string }[]; '/api/config': { theme: string } }>()
    .data('/api/todos', [{ id: '1' }])
    .data('/api/config', { theme: 'dark' })
    .done();
  const server = await mockr({ endpoints: defs as never, ...extra });
  open.push(server);
  return server;
}

const dataUrl = (url: string, epUrl: string) => `${url}/__mockr/endpoints/${encodeURIComponent(epUrl)}/data`;

describe('POST /__mockr/reset', () => {
  it('restores mutated endpoint data', async () => {
    const server = await serve();
    await fetch(`${server.url}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '2' }),
    });
    expect(await (await fetch(`${server.url}/api/todos`)).json()).toHaveLength(2);

    const res = await fetch(`${server.url}/__mockr/reset`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reset: true });
    expect(await (await fetch(`${server.url}/api/todos`)).json()).toHaveLength(1);
  });

  it('clears the runtime global delay', async () => {
    const server = await serve();
    await fetch(`${server.url}/__mockr/delay`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 200 }),
    });
    await fetch(`${server.url}/__mockr/reset`, { method: 'POST' });
    expect(await (await fetch(`${server.url}/__mockr/delay`)).json()).toMatchObject({ global: null });
  });
});

describe('PUT /__mockr/target', () => {
  it('switches the proxy target at runtime', async () => {
    const server = await serve({ proxy: { target: 'http://localhost:9' } });
    const res = await fetch(`${server.url}/__mockr/target`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'http://localhost:10' }),
    });
    expect(res.status).toBe(200);
    expect(await (await fetch(`${server.url}/__mockr/target`)).json()).toMatchObject({
      target: 'http://localhost:10',
    });
  });

  it('resolves a named target from proxy.targets', async () => {
    const server = await serve({
      proxy: { target: 'http://localhost:9', targets: { staging: 'http://staging.test' } },
    });
    await fetch(`${server.url}/__mockr/target`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'staging' }),
    });
    expect(await (await fetch(`${server.url}/__mockr/target`)).json()).toMatchObject({
      target: 'http://staging.test',
    });
  });

  it('lists the configured named targets', async () => {
    const server = await serve({
      proxy: { target: 'http://localhost:9', targets: { staging: 'http://staging.test' } },
    });
    expect(await (await fetch(`${server.url}/__mockr/target`)).json()).toMatchObject({
      targets: { staging: 'http://staging.test' },
    });
  });

  it('rejects a body without a target', async () => {
    const server = await serve();
    const res = await fetch(`${server.url}/__mockr/target`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});

describe('endpoint data editing (/__mockr/endpoints/:url/data)', () => {
  it('reads a list endpoint store', async () => {
    const server = await serve();
    const res = await fetch(dataUrl(server.url, '/api/todos'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ url: '/api/todos', kind: 'list', data: [{ id: '1' }] });
  });

  it('reads a record endpoint store', async () => {
    const server = await serve();
    expect(await (await fetch(dataUrl(server.url, '/api/config'))).json()).toMatchObject({
      kind: 'record',
      data: { theme: 'dark' },
    });
  });

  it('replaces a list store and serves the new data', async () => {
    const server = await serve();
    const res = await fetch(dataUrl(server.url, '/api/todos'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [{ id: '9' }, { id: '10' }] }),
    });
    expect(res.status).toBe(200);
    expect(await (await fetch(`${server.url}/api/todos`)).json()).toEqual([{ id: '9' }, { id: '10' }]);
  });

  it('replaces a record store', async () => {
    const server = await serve();
    await fetch(dataUrl(server.url, '/api/config'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { theme: 'light' } }),
    });
    expect(await (await fetch(`${server.url}/api/config`)).json()).toMatchObject({ theme: 'light' });
  });

  it('rejects an array written to a record store', async () => {
    const server = await serve();
    const res = await fetch(dataUrl(server.url, '/api/config'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [1, 2] }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects a non-array written to a list store', async () => {
    const server = await serve();
    const res = await fetch(dataUrl(server.url, '/api/todos'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { id: '1' } }),
    });
    expect(res.status).toBe(400);
  });

  it('404s an unknown endpoint', async () => {
    const server = await serve();
    expect((await fetch(dataUrl(server.url, '/api/nope'))).status).toBe(404);
  });
});

describe('GET /__mockr/endpoints without a recorder', () => {
  it('lists endpoints (the UI needs them whether or not recording is on)', async () => {
    const server = await serve();
    const res = await fetch(`${server.url}/__mockr/endpoints`);
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ url: string; type: string; enabled: boolean; delay: unknown; fault: unknown; group: string }>;
    expect(list).toContainEqual(
      expect.objectContaining({ url: '/api/todos', type: 'data', enabled: true, delay: null, fault: null }),
    );
    expect(list.every((e) => typeof e.group === 'string')).toBe(true);
  });
});

describe('endpoint enable/disable without a recorder', () => {
  it('toggles an endpoint off and on (the Routes page switch)', async () => {
    const server = await serve();
    const off = await fetch(`${server.url}/__mockr/endpoints/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '/api/todos', enabled: false }),
    });
    expect(off.status).toBe(200);

    const list = (await (await fetch(`${server.url}/__mockr/endpoints`)).json()) as Array<{ url: string; enabled: boolean }>;
    expect(list.find((e) => e.url === '/api/todos')?.enabled).toBe(false);
    // Disabled endpoints fall through; with no proxy configured that is a 404.
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(404);

    const on = await fetch(`${server.url}/__mockr/endpoints/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '/api/todos', enabled: true }),
    });
    expect(on.status).toBe(200);
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
  });
});

describe('endpoint groups', () => {
  it('uses the name mockGroup declared, not a segment guessed from the URL', async () => {
    // URL-derived would be 'messages'; the declared name must win.
    const group = mockGroup<{ '/api/v1/messages/': { id: string }[] }>({ name: 'broadcast' })
      .data('/api/v1/messages/', [{ id: '1' }])
      .done();
    const server = await mockr({ endpoints: group as never });
    open.push(server);

    const list = (await (await fetch(`${server.url}/__mockr/endpoints`)).json()) as Array<{ url: string; group: string }>;
    expect(list[0].group).toBe('broadcast');

    // The OpenAPI tag follows the same group, so Swagger UI and the console agree.
    const doc = (await (await fetch(`${server.url}/__mockr/openapi.json`)).json()) as {
      tags?: Array<{ name: string }>;
      paths: Record<string, Record<string, { tags?: string[] }>>;
    };
    expect(doc.tags?.map((tag) => tag.name)).toEqual(['broadcast']);
    expect(doc.paths['/api/v1/messages/'].get.tags).toEqual(['broadcast']);
  });

  it('falls back to the URL-derived group when mockGroup is unnamed', async () => {
    const group = mockGroup<{ '/api/todos': { id: string }[] }>().data('/api/todos', [{ id: '1' }]).done();
    const server = await mockr({ endpoints: group as never });
    open.push(server);

    const list = (await (await fetch(`${server.url}/__mockr/endpoints`)).json()) as Array<{ url: string; group: string }>;
    expect(list[0].group).toBe('todos');
  });
});
