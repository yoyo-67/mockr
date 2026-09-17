import type { EndpointDelay, FaultConfig } from '../types.js';

/**
 * A viewer's own choices, kept between page loads.
 *
 * Mocks in a worker are opt-in per browser, so the choices are per browser too:
 * which endpoints are off, how slow, which fault, which scenario is pinned.
 * Losing them on reload would hand the viewer back a default they already
 * rejected, which is the difference between a usable panel and a toy.
 *
 * Deliberately not `localStorage`: a service worker has none. The default
 * implementation uses the Cache API, which a worker does have and which
 * survives a restart; a test passes an in-memory one.
 */

export interface StoredPreferences {
  /** URLs the viewer turned off. */
  disabled?: string[];
  globalDelay?: EndpointDelay | null;
  globalFault?: FaultConfig | null;
  delays?: Array<{ url: string; delay: EndpointDelay }>;
  faults?: Array<{ url: string; fault: FaultConfig }>;
  /** Request-scenario pins, as `[url, verb, name]`. */
  pins?: Array<{ url: string; method: string; name: string }>;
  globalPin?: string | null;
  activeScenario?: string | null;
}

export interface PreferenceStore {
  load(): Promise<StoredPreferences | null>;
  save(preferences: StoredPreferences): Promise<void>;
}

/** For tests, and for a viewer who would rather nothing were remembered. */
export function createMemoryPreferences(initial: StoredPreferences | null = null): PreferenceStore {
  let held = initial;

  return {
    load: async () => held,
    save: async (preferences) => {
      held = preferences;
    },
  };
}

/** The synthetic request the preferences are stored against. */
const KEY = 'https://mockr.invalid/preferences';
const CACHE_NAME = 'mockr-preferences';

/**
 * Cache-API backed store — what a service worker actually gets. The Cache API
 * holds Responses, so the preferences ride as the body of one.
 */
export function createCachePreferences(
  cacheStorage: CacheStorage,
  cacheName: string = CACHE_NAME,
): PreferenceStore {
  return {
    async load() {
      const cache = await cacheStorage.open(cacheName);
      const hit = await cache.match(KEY);
      if (!hit) return null;

      return (await hit.json()) as StoredPreferences;
    },

    async save(preferences) {
      const cache = await cacheStorage.open(cacheName);
      await cache.put(
        KEY,
        new Response(JSON.stringify(preferences), {
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
  };
}
