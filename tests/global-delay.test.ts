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

async function serverWith(delayOnTodos?: number) {
  const defs = mockGroup<{ '/api/todos': { id: string }[]; '/api/users': { id: string }[] }>()
    .data('/api/todos', [{ id: '1' }])
    .data('/api/users', [{ id: '1' }])
    .done();
  if (delayOnTodos !== undefined) {
    (defs as unknown as Array<{ url: string; delay?: number }>).find((d) => d.url === '/api/todos')!.delay = delayOnTodos;
  }
  const server = await mockr({ endpoints: defs as never });
  open.push(server);
  return server;
}

const setGlobal = (url: string, value: unknown) =>
  fetch(`${url}/__mockr/delay`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  });

describe('runtime global delay (GET/PUT/DELETE /__mockr/delay)', () => {
  it('reports no global delay by default', async () => {
    const server = await serverWith();
    const res = await fetch(`${server.url}/__mockr/delay`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ global: null });
  });

  it('lists every endpoint with its current delay', async () => {
    const server = await serverWith(120);
    const body = (await (await fetch(`${server.url}/__mockr/delay`)).json()) as {
      endpoints: Array<{ url: string; delay: unknown }>;
    };
    expect(body.endpoints).toContainEqual(expect.objectContaining({ url: '/api/todos', delay: 120 }));
    expect(body.endpoints).toContainEqual(expect.objectContaining({ url: '/api/users', delay: null }));
  });

  it('PUT sets a fixed global delay applied to every request', async () => {
    const server = await serverWith();
    expect((await setGlobal(server.url, 80)).status).toBe(200);

    const start = Date.now();
    const res = await fetch(`${server.url}/api/users`);
    const elapsed = Date.now() - start;

    expect(res.headers.get('x-mockr-delay')).toBe('80');
    expect(elapsed).toBeGreaterThanOrEqual(70);
  });

  it('GET reflects the global delay after a PUT', async () => {
    const server = await serverWith();
    await setGlobal(server.url, { min: 10, max: 20 });
    expect(await (await fetch(`${server.url}/__mockr/delay`)).json()).toMatchObject({
      global: { min: 10, max: 20 },
    });
  });

  it('applies the global delay to unmocked (non-endpoint) requests too', async () => {
    const server = await serverWith();
    await setGlobal(server.url, 60);
    const start = Date.now();
    const res = await fetch(`${server.url}/nope`);
    expect(Date.now() - start).toBeGreaterThanOrEqual(50);
    expect(res.headers.get('x-mockr-delay')).toBe('60');
  });

  it('never delays control routes', async () => {
    const server = await serverWith();
    await setGlobal(server.url, 500);
    const start = Date.now();
    await fetch(`${server.url}/__mockr/endpoints`);
    expect(Date.now() - start).toBeLessThan(400);
  });

  it('lets a per-route delay win over the global one (never additive)', async () => {
    const server = await serverWith(0);
    await setGlobal(server.url, 300);
    const start = Date.now();
    const res = await fetch(`${server.url}/api/todos`);
    expect(Date.now() - start).toBeLessThan(250);
    expect(res.headers.get('x-mockr-delay')).toBe('0');
  });

  it('DELETE clears the global delay', async () => {
    const server = await serverWith();
    await setGlobal(server.url, 200);
    const res = await fetch(`${server.url}/__mockr/delay`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ global: null });

    const start = Date.now();
    const hit = await fetch(`${server.url}/api/users`);
    expect(Date.now() - start).toBeLessThan(150);
    expect(hit.headers.get('x-mockr-delay')).toBeNull();
  });

  it('PUT { value: null } clears it as well', async () => {
    const server = await serverWith();
    await setGlobal(server.url, 200);
    await setGlobal(server.url, null);
    expect(await (await fetch(`${server.url}/__mockr/delay`)).json()).toMatchObject({ global: null });
  });

  it('rejects an invalid delay value with the shared validator message', async () => {
    const server = await serverWith();
    const res = await setGlobal(server.url, -5);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toMatch(/delay must be >= 0/);
  });

  it('rejects a missing value field', async () => {
    const server = await serverWith();
    const res = await fetch(`${server.url}/__mockr/delay`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it('server.reset() clears the runtime global delay', async () => {
    const server = await serverWith();
    await setGlobal(server.url, 200);
    await server.reset();
    expect(await (await fetch(`${server.url}/__mockr/delay`)).json()).toMatchObject({ global: null });
  });
});
