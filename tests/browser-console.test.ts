import { describe, it, expect } from 'vitest';
import { createMockrConsole, type ConsoleDeps } from '../src/browser/client.js';

interface FakeRegistration {
  scope: string;
  scriptURL: string;
  unregistered: boolean;
}

/** The bits of `navigator.serviceWorker` the console touches. */
function fakeServiceWorker(existing: FakeRegistration[] = []) {
  const registrations = [...existing];

  return {
    registrations,
    async register(url: string) {
      const registration = { scope: 'https://host/', scriptURL: url, unregistered: false };
      registrations.push(registration);

      return {
        ...registration,
        unregister: async () => {
          registration.unregistered = true;

          return true;
        },
      };
    },
    async getRegistrations() {
      return registrations
        .filter((registration) => !registration.unregistered)
        .map((registration) => ({
          ...registration,
          unregister: async () => {
            registration.unregistered = true;

            return true;
          },
        }));
    },
  };
}

function deps(overrides: Partial<ConsoleDeps> & { hostname?: string } = {}) {
  const store = new Map<string, string>();
  const reloads: number[] = [];
  const opened: string[] = [];
  const serviceWorker = overrides.serviceWorker ?? fakeServiceWorker();

  const base: ConsoleDeps = {
    hostname: overrides.hostname ?? 'dev04.dev.example.com',
    hosts: ['*.dev.example.com'],
    workerUrl: '/mockr-sw.js',
    serviceWorker: serviceWorker as never,
    storage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => void store.set(key, value),
      removeItem: (key) => void store.delete(key),
    },
    reload: () => void reloads.push(1),
    open: (url) => void opened.push(url),
    ...overrides,
  };

  return { deps: base, store, reloads, opened, serviceWorker };
}

/**
 * The switch a developer flips: `mockr.on()` in the devtools console of a
 * deployed dev build, no local server anywhere. The state machine is tested
 * against fakes; `installMockrConsole` is the thin wiring to real globals.
 */
describe('mockr console', () => {
  it('registers the worker and reloads so the page comes back mocked', async () => {
    const { deps: d, reloads, serviceWorker } = deps();
    const mockr = createMockrConsole(d)!;

    await mockr.on();

    expect(serviceWorker.registrations.map((r) => r.scriptURL)).toEqual(['/mockr-sw.js']);
    expect(reloads).toHaveLength(1);
  });

  it('remembers it is on across reloads', async () => {
    const { deps: d, store } = deps();
    const mockr = createMockrConsole(d)!;

    await mockr.on();

    expect(store.get('mockr')).toBe('on');
    expect(createMockrConsole(d)!.status().on).toBe(true);
  });

  it('unregisters the worker and reloads on off()', async () => {
    const { deps: d, reloads, serviceWorker, store } = deps();
    const mockr = createMockrConsole(d)!;
    await mockr.on();

    await mockr.off();

    expect(serviceWorker.registrations.every((r) => r.unregistered)).toBe(true);
    expect(store.has('mockr')).toBe(false);
    expect(reloads).toHaveLength(2);
  });

  it('reports what a developer needs to see', async () => {
    const { deps: d } = deps();

    const status = createMockrConsole(d)!.status();

    expect(status).toEqual({
      on: false,
      host: 'dev04.dev.example.com',
      allowed: true,
      groups: null,
      panel: '/__mockr/',
      worker: '/mockr-sw.js',
    });
  });

  it('opens the control panel', () => {
    const { deps: d, opened } = deps();

    createMockrConsole(d)!.panel();

    expect(opened).toEqual(['/__mockr/']);
  });

  it('is not created at all on a host that is not allowed', () => {
    const { deps: d } = deps({ hostname: 'app.example.com' });

    expect(createMockrConsole(d)).toBeNull();
  });

  it('unregisters a worker left behind on a host that is not allowed', async () => {
    // The dangerous case: mocks were switched on while a host was allowed, the
    // allowlist changed (or the build was promoted), and the worker is still
    // there. Loading the page has to take it away.
    const serviceWorker = fakeServiceWorker([
      { scope: 'https://host/', scriptURL: '/mockr-sw.js', unregistered: false },
    ]);
    const { deps: d } = deps({ hostname: 'app.example.com', serviceWorker: serviceWorker as never });

    expect(createMockrConsole(d)).toBeNull();
    await Promise.resolve();
    await Promise.resolve();

    expect(serviceWorker.registrations[0].unregistered).toBe(true);
  });

  it('leaves another app’s service worker alone', async () => {
    const serviceWorker = fakeServiceWorker([
      { scope: 'https://host/', scriptURL: '/push-worker.js', unregistered: false },
    ]);
    const { deps: d } = deps({ hostname: 'app.example.com', serviceWorker: serviceWorker as never });

    createMockrConsole(d);
    await Promise.resolve();
    await Promise.resolve();

    expect(serviceWorker.registrations[0].unregistered).toBe(false);
  });

  it('refuses to turn on where service workers are unavailable', async () => {
    const { deps: d } = deps({ serviceWorker: undefined });
    const mockr = createMockrConsole(d)!;

    await expect(mockr.on()).rejects.toThrow(/service workers/i);
  });

  it('turns on only the groups the developer picked', async () => {
    const { deps: d, serviceWorker } = deps();
    const mockr = createMockrConsole(d)!;

    await mockr.on({ groups: ['broadcast', 'project'] });

    expect(serviceWorker.registrations.map((r) => r.scriptURL)).toEqual([
      '/mockr-sw.js?groups=broadcast%2Cproject',
    ]);
  });

  it('reports which groups are on, and null when that means all of them', async () => {
    const { deps: d } = deps();
    const mockr = createMockrConsole(d)!;

    await mockr.on({ groups: ['broadcast'] });
    expect(createMockrConsole(d)!.status().groups).toEqual(['broadcast']);

    await mockr.on();
    expect(createMockrConsole(d)!.status().groups).toBeNull();
  });
});
