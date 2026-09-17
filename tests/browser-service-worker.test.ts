import { describe, it, expect } from 'vitest';
import { mockGroup } from '../src/index.js';
import { startMockrWorker, type WorkerGlobalLike } from '../src/browser/service-worker.js';

type Endpoints = { '/api/todos': Array<{ id: number; title: string }> };

const todos = () =>
  mockGroup<Endpoints>()
    .data('/api/todos', [{ id: 1, title: 'Buy milk' }])
    .done();

interface FakeFetchEvent {
  request: Request;
  respondWith(response: Response | Promise<Response>): void;
  responded: Promise<Response> | null;
}

/** A worker global that records what the entry registered, so a test can drive it. */
function fakeWorkerGlobal(
  hostname: string,
  origin = `https://${hostname}`,
  search = '',
): WorkerGlobalLike & {
  fire(type: string, event?: unknown): Promise<void>;
  fireFetch(request: Request): Promise<Response | null>;
  skipWaitingCalls: number;
  claimCalls: number;
} {
  const listeners = new Map<string, Array<(event: any) => void>>();
  let skipWaitingCalls = 0;
  let claimCalls = 0;

  const global = {
    location: { hostname, origin, search },
    addEventListener(type: string, listener: (event: any) => void) {
      const bucket = listeners.get(type) ?? [];
      bucket.push(listener);
      listeners.set(type, bucket);
    },
    skipWaiting() {
      skipWaitingCalls++;
    },
    clients: {
      claim() {
        claimCalls++;
      },
    },
    get skipWaitingCalls() {
      return skipWaitingCalls;
    },
    get claimCalls() {
      return claimCalls;
    },
    async fire(type: string, event: unknown = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    async fireFetch(request: Request): Promise<Response | null> {
      const bucket = listeners.get('fetch') ?? [];
      if (bucket.length === 0) return null;
      const event: FakeFetchEvent = {
        request,
        responded: null,
        respondWith(response) {
          event.responded = Promise.resolve(response);
        },
      };
      for (const listener of bucket) listener(event);
      if (!event.responded) return null;

      return event.responded;
    },
  };

  return global as never;
}

describe('startMockrWorker', () => {
  it('remembers the viewer’s panel choices through the Cache API by default', async () => {
    const entries = new Map<string, Response>();
    const cache = {
      async match(key: string) {
        return entries.get(key)?.clone();
      },
      async put(key: string, response: Response) {
        entries.set(key, response);
      },
    };
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');
    (self as unknown as { caches: unknown }).caches = { open: async () => cache };
    startMockrWorker({ groups: [todos()], self });

    await self.fireFetch(
      new Request('http://localhost:3000/__mockr/delay', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 30 }),
      }),
    );
    // A save is fire-and-forget, so let it land.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(entries.size).toBe(1);
    expect(await [...entries.values()][0].clone().json()).toMatchObject({ globalDelay: 30 });
  });

  it('answers a mocked request from inside the worker', async () => {
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');
    startMockrWorker({ groups: [todos()], self });

    const res = await self.fireFetch(new Request('http://localhost:3000/api/todos'));

    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual([{ id: 1, title: 'Buy milk' }]);
  });

  it('hands an unmocked request to the network untouched', async () => {
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');
    const seen: string[] = [];
    const network: typeof fetch = async (input) => {
      seen.push(typeof input === 'string' ? input : (input as Request).url);

      return new Response('from the network', { status: 418 });
    };
    startMockrWorker({ groups: [todos()], self, fetchImpl: network });

    const res = await self.fireFetch(new Request('http://localhost:3000/api/projects'));

    expect(res?.status).toBe(418);
    expect(seen).toEqual(['http://localhost:3000/api/projects']);
  });

  it('never touches a cross-origin request', async () => {
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');
    startMockrWorker({ groups: [todos()], self });

    // Same path, another origin: a third-party API is not ours to answer.
    expect(await self.fireFetch(new Request('https://tiles.example.com/api/todos'))).toBeNull();
  });

  it('serves the control panel from inside the worker', async () => {
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');
    startMockrWorker({ groups: [todos()], self });

    const res = await self.fireFetch(new Request('http://localhost:3000/__mockr/'));

    expect(res?.status).toBe(200);
    expect(await res?.text()).toContain('<div id="root"></div>');
  });

  it('takes over without waiting for the page to be closed and reopened', async () => {
    const self = fakeWorkerGlobal('localhost');
    startMockrWorker({ groups: [todos()], self });

    await self.fire('install');
    await self.fire('activate');

    expect(self.skipWaitingCalls).toBe(1);
    expect(self.claimCalls).toBe(1);
  });

  it('refuses to start on a host that is not allowed', async () => {
    const self = fakeWorkerGlobal('app.example.com');

    const started = startMockrWorker({ groups: [todos()], self });

    expect(started).toBe(false);
    // No fetch listener at all: a worker left registered on production serves
    // nothing, rather than serving mocks.
    expect(await self.fireFetch(new Request('https://app.example.com/api/todos'))).toBeNull();
  });

  it('starts on a host the caller allows', async () => {
    const self = fakeWorkerGlobal('dev04.dev.example.com');

    const started = startMockrWorker({
      groups: [todos()],
      hosts: ['*.dev.example.com'],
      self,
    });

    expect(started).toBe(true);
    const res = await self.fireFetch(new Request('https://dev04.dev.example.com/api/todos'));
    expect(res?.status).toBe(200);
  });

  it('still refuses production when the caller allows dev hosts', async () => {
    const self = fakeWorkerGlobal('app.example.com');

    expect(
      startMockrWorker({ groups: [todos()], hosts: ['*.dev.example.com'], self }),
    ).toBe(false);
  });

  it('serves only the groups the registration asked for', async () => {
    const settings = mockGroup<{ '/api/settings': { theme: string } }>({ name: 'settings' })
      .data('/api/settings', { theme: 'dark' })
      .done();
    const picked = mockGroup<Endpoints>({ name: 'todos' })
      .data('/api/todos', [{ id: 1, title: 'Buy milk' }])
      .done();
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000', '?groups=todos');
    const network: typeof fetch = async () => new Response(null, { status: 418 });

    startMockrWorker({ groups: [picked, settings], self, fetchImpl: network });

    expect((await self.fireFetch(new Request('http://localhost:3000/api/todos')))?.status).toBe(200);
    // Not picked: the request goes to the network like any unmocked one.
    expect((await self.fireFetch(new Request('http://localhost:3000/api/settings')))?.status).toBe(418);
  });

  it('serves every group when the registration picked none', async () => {
    const settings = mockGroup<{ '/api/settings': { theme: string } }>({ name: 'settings' })
      .data('/api/settings', { theme: 'dark' })
      .done();
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000');

    startMockrWorker({ groups: [todos(), settings], self });

    expect((await self.fireFetch(new Request('http://localhost:3000/api/settings')))?.status).toBe(200);
  });

  it('still lets the panel through when only some groups are on', async () => {
    const self = fakeWorkerGlobal('localhost', 'http://localhost:3000', '?groups=nothing-matches');

    startMockrWorker({ groups: [todos()], self });

    expect((await self.fireFetch(new Request('http://localhost:3000/__mockr/endpoints')))?.status).toBe(200);
  });
});
