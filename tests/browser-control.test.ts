import { describe, it, expect } from 'vitest';
import { mockGroup } from '../src/index.js';
import { createBrowserRuntime, type BrowserRuntime } from '../src/browser/runtime.js';

type Todo = { id: number; title: string; done: boolean };
type Settings = { theme: string };
type Endpoints = {
  '/api/todos': Todo[];
  '/api/settings': Settings;
};

function runtime(): BrowserRuntime {
  const todos = mockGroup<Endpoints>({ name: 'todos' })
    .data('/api/todos', [{ id: 1, title: 'Buy milk', done: false }])
    .done();
  const settings = mockGroup<Endpoints>({ name: 'settings' })
    .data('/api/settings', { theme: 'dark' })
    .done();

  return createBrowserRuntime({ groups: [todos, settings] });
}

const get = (rt: BrowserRuntime, path: string) =>
  rt.handle(new Request(`https://app.example.com${path}`));

const send = (rt: BrowserRuntime, method: string, path: string, body?: unknown) =>
  rt.handle(
    new Request(`https://app.example.com${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

/**
 * The control panel is a pure fetch client of `/__mockr/*` (see
 * src/ui/app/api.ts). Answer those routes in the worker and every panel page
 * works there unchanged — so these assert the shapes that client expects.
 */
describe('browser runtime control API', () => {
  it('lists endpoints with the fields the Routes page renders', async () => {
    const res = await get(runtime(), '/__mockr/endpoints');

    expect(res?.status).toBe(200);
    const list = (await res?.json()) as Array<Record<string, unknown>>;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      url: '/api/todos',
      verbs: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      type: 'data',
      enabled: true,
      itemCount: 1,
      delay: null,
      fault: null,
      group: 'todos',
      hasParams: false,
    });
  });

  it('reports scenario state for the Scenarios page', async () => {
    const res = await get(runtime(), '/__mockr/state');

    expect(await res?.json()).toEqual({
      scenarios: [],
      activeScenario: null,
      requestScenario: { global: null, endpoints: [] },
    });
  });

  it('disables an endpoint, which sends its requests to the network', async () => {
    const rt = runtime();

    await send(rt, 'POST', '/__mockr/endpoints/toggle', { url: '/api/todos', enabled: false });

    expect(await get(rt, '/api/todos')).toBeNull();
  });

  it('re-enables a disabled endpoint', async () => {
    const rt = runtime();

    await send(rt, 'POST', '/__mockr/endpoints/toggle', { url: '/api/todos', enabled: false });
    await send(rt, 'POST', '/__mockr/endpoints/toggle', { url: '/api/todos', enabled: true });

    expect((await get(rt, '/api/todos'))?.status).toBe(200);
  });

  it('reads and writes a list store straight from the panel', async () => {
    const rt = runtime();

    const saved = await send(rt, 'PUT', '/__mockr/endpoints/%2Fapi%2Ftodos/data', {
      data: [{ id: 5, title: 'Replaced', done: true }],
    });

    expect(await saved?.json()).toEqual({
      url: '/api/todos',
      kind: 'list',
      data: [{ id: 5, title: 'Replaced', done: true }],
    });
    const read = await get(rt, '/__mockr/endpoints/%2Fapi%2Ftodos/data');
    expect(((await read?.json()) as { data: Todo[] }).data).toEqual([
      { id: 5, title: 'Replaced', done: true },
    ]);
    expect(await (await get(rt, '/api/todos'))?.json()).toEqual([
      { id: 5, title: 'Replaced', done: true },
    ]);
  });

  it('reports a record store as a record', async () => {
    const res = await get(runtime(), '/__mockr/endpoints/%2Fapi%2Fsettings/data');

    expect(await res?.json()).toEqual({ url: '/api/settings', kind: 'record', data: { theme: 'dark' } });
  });

  it('holds a global delay and reports it back', async () => {
    const rt = runtime();

    const put = await send(rt, 'PUT', '/__mockr/delay', { value: 20 });
    expect(await put?.json()).toMatchObject({ global: 20 });

    const started = Date.now();
    const mocked = await get(rt, '/api/todos');
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
    expect(mocked?.headers.get('x-mockr-delay')).toBe('20');

    await send(rt, 'DELETE', '/__mockr/delay');
    expect(((await (await get(rt, '/__mockr/delay'))?.json()) as { global: unknown }).global).toBeNull();
  });

  it('holds a per-endpoint delay, which wins over the global one', async () => {
    const rt = runtime();

    await send(rt, 'PUT', '/__mockr/delay', { value: 500 });
    await send(rt, 'PUT', '/__mockr/endpoints/%2Fapi%2Ftodos/delay', { value: 0 });

    const mocked = await get(rt, '/api/todos');

    expect(mocked?.headers.get('x-mockr-delay')).toBe('0');
  });

  it('injects a global fault at rate 1', async () => {
    const rt = runtime();

    await send(rt, 'PUT', '/__mockr/fault', { rate: 1, status: 503 });
    const res = await get(rt, '/api/todos');

    expect(res?.status).toBe(503);
    expect(res?.headers.get('x-mockr-fault')).toBe('injected');
  });

  it('injects a per-endpoint fault only on that endpoint', async () => {
    const rt = runtime();

    await send(rt, 'PUT', '/__mockr/endpoints/%2Fapi%2Ftodos/fault', { rate: 1, status: 500 });

    expect((await get(rt, '/api/todos'))?.status).toBe(500);
    expect((await get(rt, '/api/settings'))?.status).toBe(200);
  });

  it('clears an injected fault', async () => {
    const rt = runtime();

    await send(rt, 'PUT', '/__mockr/fault', { rate: 1, status: 503 });
    await send(rt, 'DELETE', '/__mockr/fault');

    expect((await get(rt, '/api/todos'))?.status).toBe(200);
  });

  it('logs served requests for the panel, and never logs control calls', async () => {
    const rt = runtime();

    await get(rt, '/api/todos');
    const res = await get(rt, '/__mockr/requests');

    const log = (await res?.json()) as { capacity: number; entries: Array<Record<string, unknown>> };
    expect(log.capacity).toBeGreaterThan(0);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({
      method: 'GET',
      path: '/api/todos',
      status: 200,
      source: 'mock',
      endpoint: '/api/todos',
    });
  });

  it('clears the request log', async () => {
    const rt = runtime();

    await get(rt, '/api/todos');
    await send(rt, 'DELETE', '/__mockr/requests');

    const log = (await (await get(rt, '/__mockr/requests'))?.json()) as { entries: unknown[] };
    expect(log.entries).toEqual([]);
  });

  it('reports no proxy target — in a browser the upstream is the network', async () => {
    const res = await get(runtime(), '/__mockr/target');

    expect(await res?.json()).toEqual({
      target: null,
      targets: null,
      enabled: false,
      runtime: 'worker',
    });
  });

  it('resets stores, delay, fault and the log', async () => {
    const rt = runtime();

    await send(rt, 'POST', '/api/todos', { id: 2, title: 'Extra', done: false });
    await send(rt, 'PUT', '/__mockr/delay', { value: 50 });
    await send(rt, 'PUT', '/__mockr/fault', { rate: 1, status: 500 });

    await send(rt, 'POST', '/__mockr/reset');

    const log = (await (await get(rt, '/__mockr/requests'))?.json()) as { entries: unknown[] };
    expect(log.entries).toEqual([]);
    const delay = (await (await get(rt, '/__mockr/delay'))?.json()) as { global: unknown };
    expect(delay.global).toBeNull();
    expect(await (await get(rt, '/api/todos'))?.json()).toEqual([
      { id: 1, title: 'Buy milk', done: false },
    ]);
  });

  it('exports the served surface as OpenAPI for the Swagger page', async () => {
    const res = await get(runtime(), '/__mockr/openapi.json');

    const doc = (await res?.json()) as { paths: Record<string, Record<string, unknown>> };
    expect(Object.keys(doc.paths)).toContain('/api/todos');
    expect(doc.paths['/api/todos']).toHaveProperty('get');
    expect(doc.paths['/api/todos']).toHaveProperty('post');
  });
});
