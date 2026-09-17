import { describe, it, expect } from 'vitest';
import { mockGroup } from '../src/index.js';
import { createBrowserRuntime } from '../src/browser/runtime.js';
import { createCachePreferences, createMemoryPreferences } from '../src/browser/preferences.js';

/** The slice of CacheStorage the store uses, backed by a Map. */
function fakeCacheStorage() {
  const entries = new Map<string, Response>();
  const opened: string[] = [];
  const cache = {
    async match(key: string) {
      const hit = entries.get(key);

      return hit ? hit.clone() : undefined;
    },
    async put(key: string, response: Response) {
      entries.set(key, response);
    },
  };

  return {
    opened,
    async open(name: string) {
      opened.push(name);

      return cache;
    },
  };
}

type Endpoints = {
  '/api/todos': Array<{ id: number; title: string }>;
  '/api/settings': { theme: string };
};

const groups = () => [
  mockGroup<Endpoints>({ name: 'todos' })
    .data('/api/todos', [{ id: 1, title: 'Buy milk' }])
    .get('/api/todos', {
      scenarios: { empty: () => [] },
      fn: (_req, ctx) => ctx.endpoint('/api/todos').data,
    })
    .done(),
  mockGroup<Endpoints>({ name: 'settings' }).data('/api/settings', { theme: 'dark' }).done(),
];

const get = (rt: { handle(r: Request): Promise<Response | null> }, path: string) =>
  rt.handle(new Request(`https://app.example.com${path}`));

const send = (
  rt: { handle(r: Request): Promise<Response | null> },
  method: string,
  path: string,
  body?: unknown,
) =>
  rt.handle(
    new Request(`https://app.example.com${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

/**
 * A viewer's own choices — which endpoints are on, how slow, which scenario —
 * have to survive a reload, or the panel is unusable in a worker: every reload
 * would hand them back a default they already rejected.
 */
describe('browser runtime preferences', () => {
  it('works with no store at all', async () => {
    const rt = createBrowserRuntime({ groups: groups() });

    expect((await get(rt, '/api/todos'))?.status).toBe(200);
  });

  it('remembers a disabled endpoint across a restart', async () => {
    const preferences = createMemoryPreferences();
    const first = createBrowserRuntime({ groups: groups(), preferences });
    await send(first, 'POST', '/__mockr/endpoints/toggle', { url: '/api/todos', enabled: false });

    const second = createBrowserRuntime({ groups: groups(), preferences });

    expect(await get(second, '/api/todos')).toBeNull();
    expect((await get(second, '/api/settings'))?.status).toBe(200);
  });

  it('remembers a global delay across a restart', async () => {
    const preferences = createMemoryPreferences();
    const first = createBrowserRuntime({ groups: groups(), preferences });
    await send(first, 'PUT', '/__mockr/delay', { value: 7 });

    const second = createBrowserRuntime({ groups: groups(), preferences });

    expect((await get(second, '/api/todos'))?.headers.get('x-mockr-delay')).toBe('7');
  });

  it('remembers a per-endpoint fault across a restart', async () => {
    const preferences = createMemoryPreferences();
    const first = createBrowserRuntime({ groups: groups(), preferences });
    await send(first, 'PUT', '/__mockr/endpoints/%2Fapi%2Ftodos/fault', { rate: 1, status: 500 });

    const second = createBrowserRuntime({ groups: groups(), preferences });

    expect((await get(second, '/api/todos'))?.status).toBe(500);
    expect((await get(second, '/api/settings'))?.status).toBe(200);
  });

  it('remembers a pinned scenario across a restart', async () => {
    const preferences = createMemoryPreferences();
    const first = createBrowserRuntime({ groups: groups(), preferences });
    await send(first, 'POST', '/__mockr/request-scenario', {
      url: '/api/todos',
      method: 'GET',
      name: 'empty',
    });

    const second = createBrowserRuntime({ groups: groups(), preferences });

    expect(await (await get(second, '/api/todos'))?.json()).toEqual([]);
  });

  it('remembers what a reset cleared, and what it deliberately did not', async () => {
    const preferences = createMemoryPreferences();
    const first = createBrowserRuntime({ groups: groups(), preferences });
    await send(first, 'POST', '/__mockr/endpoints/toggle', { url: '/api/settings', enabled: false });
    await send(first, 'PUT', '/__mockr/delay', { value: 7 });

    await send(first, 'POST', '/__mockr/reset');
    const second = createBrowserRuntime({ groups: groups(), preferences });

    // Delay goes, as on the server. An endpoint the viewer switched off stays
    // off — `server.reset()` doesn't re-enable one either, and a reset that
    // silently turned mocks back on would be a nasty surprise.
    const res = await get(second, '/api/todos');
    expect(res?.status).toBe(200);
    expect(res?.headers.get('x-mockr-delay')).toBeNull();
    expect(await get(second, '/api/settings')).toBeNull();
  });

  it('ignores a stored endpoint that no longer exists', async () => {
    // Mocks change under a viewer's stored choices all the time — a removed
    // endpoint must not break the load.
    const preferences = createMemoryPreferences({ disabled: ['/api/gone'] });

    const rt = createBrowserRuntime({ groups: groups(), preferences });

    expect((await get(rt, '/api/todos'))?.status).toBe(200);
  });

  it('survives a store that cannot be read', async () => {
    const preferences = {
      load: async () => {
        throw new Error('storage blocked');
      },
      save: async () => {
        throw new Error('storage blocked');
      },
    };

    const rt = createBrowserRuntime({ groups: groups(), preferences });

    expect((await get(rt, '/api/todos'))?.status).toBe(200);
  });

  it('round-trips through the Cache API, which is what a worker has', async () => {
    const caches = fakeCacheStorage();
    const store = createCachePreferences(caches as never);

    await store.save({ disabled: ['/api/todos'], globalDelay: 20 });

    expect(await store.load()).toEqual({ disabled: ['/api/todos'], globalDelay: 20 });
  });

  it('reads nothing from an empty Cache API', async () => {
    const store = createCachePreferences(fakeCacheStorage() as never);

    expect(await store.load()).toBeNull();
  });
});
