import { LOCAL_HOSTS, isHostAllowed } from './host-policy.js';
import { createCachePreferences } from './preferences.js';
import { createBrowserRuntime, type BrowserRuntimeConfig } from './runtime.js';

/**
 * The service-worker half: one call in a worker script turns the mock
 * definitions into a `fetch` listener.
 *
 *     // mockr-sw.ts — built as its own bundle, served from the app's root
 *     import { startMockrWorker } from '@yoyo-org/mockr/browser';
 *     import { groups } from './mocks';
 *
 *     startMockrWorker({ groups, hosts: ['*.dev.example.com'] });
 *
 * Mocked routes are answered here; everything else is left alone and goes to
 * the network as usual. Only same-origin requests are considered — a
 * third-party API is not ours to answer.
 */

/** The slice of `ServiceWorkerGlobalScope` this needs, so a test can stand in for it. */
export interface WorkerGlobalLike {
  location: { hostname: string; origin: string; search?: string };
  /** Used to remember the viewer's panel choices — a worker has no localStorage. */
  caches?: CacheStorage;
  addEventListener(type: string, listener: (event: never) => void): void;
  skipWaiting?: () => unknown;
  clients?: { claim: () => unknown };
}

export interface MockrWorkerConfig<TEndpoints = Record<string, unknown>>
  extends BrowserRuntimeConfig<TEndpoints> {
  /**
   * Hostnames allowed to run mocks, as exact names or `*.suffix`. The local
   * development hosts are always allowed; anything else has to be named.
   * A worker on any other host starts nothing at all.
   */
  hosts?: readonly string[];
  /** The worker global. Defaults to the ambient `self`. */
  self?: WorkerGlobalLike;
  /**
   * What an unmocked request is handed to. Defaults to the global `fetch` —
   * i.e. the network the page would have used. Injectable so a test can prove
   * pass-through without making a real request.
   */
  fetchImpl?: typeof fetch;
}

interface FetchEventLike {
  request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

interface ExtendableEventLike {
  waitUntil?(promise: Promise<unknown>): void;
}

/**
 * Returns whether the worker started. `false` means the host is not allowed:
 * no listener is registered, so a worker left behind on production serves
 * nothing rather than serving mocks.
 */
export function startMockrWorker<TEndpoints = Record<string, unknown>>(
  config: MockrWorkerConfig<TEndpoints>,
): boolean {
  const scope = config.self ?? (globalThis as unknown as WorkerGlobalLike);
  const hosts = [...LOCAL_HOSTS, ...(config.hosts ?? [])];

  if (!isHostAllowed(scope.location.hostname, hosts)) {
    return false;
  }

  // `mockr.on({ groups })` puts the selection on the worker's own URL — the
  // only channel a worker has before its first fetch. Routes outside it start
  // disabled, so they go to the real backend, and the panel can still turn any
  // of them on afterwards.
  const picked = new URLSearchParams(scope.location.search ?? '').get('groups');
  const runtime = createBrowserRuntime({
    ...config,
    ...(picked === null ? {} : { onlyGroups: picked.split(',').filter((name) => name !== '') }),
    // What the viewer set in the panel outlives the tab by default: the Cache
    // API is the one store a worker has.
    preferences:
      config.preferences ?? (scope.caches ? createCachePreferences(scope.caches) : undefined),
  });
  const toNetwork = config.fetchImpl ?? fetch;

  // Take over the pages in scope on first load instead of waiting for every tab
  // to close: switching mocks on is a deliberate act, and the reload that
  // follows it should already be mocked.
  scope.addEventListener('install', ((event: ExtendableEventLike) => {
    const skipped = scope.skipWaiting?.();
    if (skipped instanceof Promise) event.waitUntil?.(skipped);
  }) as (event: never) => void);

  scope.addEventListener('activate', ((event: ExtendableEventLike) => {
    const claimed = scope.clients?.claim();
    if (claimed instanceof Promise) event.waitUntil?.(claimed);
  }) as (event: never) => void);

  scope.addEventListener('fetch', ((event: FetchEventLike) => {
    const { request } = event;
    if (new URL(request.url).origin !== scope.location.origin) return;

    // respondWith has to be called synchronously to claim the request, so the
    // decision to mock is made inside the promise: a `null` from the runtime
    // becomes the network request the page would have made anyway.
    event.respondWith(
      runtime.handle(request).then((response) => response ?? toNetwork(request)),
    );
  }) as (event: never) => void);

  return true;
}
