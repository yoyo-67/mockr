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

async function serve() {
  const defs = mockGroup<{ '/api/todos': { id: string }[]; '/api/users': { id: string }[] }>()
    .data('/api/todos', [{ id: '1' }])
    .data('/api/users', [{ id: '1' }])
    .done();
  const server = await mockr({ endpoints: defs as never });
  open.push(server);
  return server;
}

const setGlobalFault = (url: string, value: unknown) =>
  fetch(`${url}/__mockr/fault`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });

const setEndpointFault = (url: string, epUrl: string, value: unknown) =>
  fetch(`${url}/__mockr/endpoints/${encodeURIComponent(epUrl)}/fault`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });

describe('fault injection (/__mockr/fault)', () => {
  it('reports no fault by default', async () => {
    const server = await serve();
    expect(await (await fetch(`${server.url}/__mockr/fault`)).json()).toMatchObject({ global: null });
  });

  it('fails every request at rate 1 with the configured status', async () => {
    const server = await serve();
    expect((await setGlobalFault(server.url, { rate: 1, status: 503 })).status).toBe(200);
    const res = await fetch(`${server.url}/api/todos`);
    expect(res.status).toBe(503);
    expect(res.headers.get('x-mockr-fault')).toBe('injected');
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
  });

  it('serves a custom fault body when given one', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1, status: 429, body: { code: 'rate_limited' } });
    const res = await fetch(`${server.url}/api/todos`);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ code: 'rate_limited' });
  });

  it('defaults to status 500', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1 });
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(500);
  });

  it('passes requests through at rate 0', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 0, status: 500 });
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
  });

  it('never faults control routes', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1, status: 500 });
    expect((await fetch(`${server.url}/__mockr/delay`)).status).toBe(200);
  });

  it('DELETE clears the global fault', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1, status: 500 });
    await fetch(`${server.url}/__mockr/fault`, { method: 'DELETE' });
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
  });

  it('rejects an out-of-range rate', async () => {
    const server = await serve();
    const res = await setGlobalFault(server.url, { rate: 2 });
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toMatch(/rate/);
  });

  it('rejects an invalid status', async () => {
    const server = await serve();
    expect((await setGlobalFault(server.url, { rate: 1, status: 99 })).status).toBe(400);
  });

  it('scopes a per-endpoint fault to that endpoint only', async () => {
    const server = await serve();
    expect((await setEndpointFault(server.url, '/api/todos', { rate: 1, status: 500 })).status).toBe(200);
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(500);
    expect((await fetch(`${server.url}/api/users`)).status).toBe(200);
  });

  it('lets a per-endpoint fault win over the global one', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1, status: 500 });
    await setEndpointFault(server.url, '/api/todos', { rate: 0 });
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
    expect((await fetch(`${server.url}/api/users`)).status).toBe(500);
  });

  it('DELETE on an endpoint clears its fault', async () => {
    const server = await serve();
    await setEndpointFault(server.url, '/api/todos', { rate: 1, status: 500 });
    await fetch(`${server.url}/__mockr/endpoints/${encodeURIComponent('/api/todos')}/fault`, { method: 'DELETE' });
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
  });

  it('404s an unknown endpoint', async () => {
    const server = await serve();
    expect((await setEndpointFault(server.url, '/api/nope', { rate: 1 })).status).toBe(404);
  });

  it('GET lists the global fault and every endpoint fault', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 0.5, status: 502 });
    await setEndpointFault(server.url, '/api/todos', { rate: 1, status: 500 });
    const state = await (await fetch(`${server.url}/__mockr/fault`)).json() as {
      global: unknown;
      endpoints: Array<{ url: string; fault: unknown }>;
    };
    expect(state.global).toMatchObject({ rate: 0.5, status: 502 });
    expect(state.endpoints).toContainEqual(expect.objectContaining({ url: '/api/todos', fault: { rate: 1, status: 500 } }));
  });

  it('server.reset() clears every fault', async () => {
    const server = await serve();
    await setGlobalFault(server.url, { rate: 1, status: 500 });
    await setEndpointFault(server.url, '/api/todos', { rate: 1, status: 500 });
    await server.reset();
    expect((await fetch(`${server.url}/api/todos`)).status).toBe(200);
    expect((await fetch(`${server.url}/api/users`)).status).toBe(200);
  });
});
