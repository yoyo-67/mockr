import { LOCAL_HOSTS, isHostAllowed } from './host-policy.js';
import { mountMockrWidget } from './widget.js';

/**
 * The page half: the switch a developer flips.
 *
 *     // main.tsx, dev builds only
 *     import { installMockrConsole } from '@yoyo-org/mockr/browser';
 *
 *     if (process.env.NODE_ENV !== 'production') {
 *       installMockrConsole({ hosts: ['*.dev.example.com'] });
 *     }
 *
 * Then, in the devtools console of a deployed dev build:
 *
 *     mockr.on()       // register the worker, reload — the app is now mocked
 *     mockr.panel()    // open the control panel
 *     mockr.off()      // unregister, reload — back to the real backend
 *
 * On a host that is not allowed, nothing is installed and any mockr worker
 * left behind is unregistered: a worker survives the deploy that removed the
 * install call, so taking it away has to be something a page load does.
 */

export interface ConsoleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ConsoleDeps {
  hostname: string;
  /** Extra hostnames allowed to run mocks. Local hosts are always allowed. */
  hosts?: readonly string[];
  /** URL the worker script is served from, e.g. `/mockr-sw.js`. */
  workerUrl: string;
  serviceWorker?: ServiceWorkerContainer;
  storage: ConsoleStorage;
  reload(): void;
  open(url: string): void;
}

export interface MockrStatus {
  on: boolean;
  host: string;
  allowed: boolean;
  /** Groups being mocked, or `null` when that means all of them. */
  groups: string[] | null;
  panel: string;
  worker: string;
}

export interface TurnOnOptions {
  /**
   * Mock only these groups (the names `mockGroup({ name })` declared), leaving
   * every other route on the real backend. Omit for all of them.
   */
  groups?: readonly string[];
}

export interface MockrConsole {
  /** Register the worker and reload, so the page comes back mocked. */
  on(options?: TurnOnOptions): Promise<void>;
  /** Unregister the worker and reload, back to the real backend. */
  off(): Promise<void>;
  status(): MockrStatus;
  /** Open the control panel. */
  panel(): void;
}

const FLAG = 'mockr';
const GROUPS = 'mockr.groups';
const PANEL = '/__mockr/';

/** Registrations of *this* worker script — never another app's worker. */
async function mockrRegistrations(
  serviceWorker: ServiceWorkerContainer,
  workerUrl: string,
): Promise<ServiceWorkerRegistration[]> {
  const all = await serviceWorker.getRegistrations();

  return all.filter((registration) => {
    const script =
      registration.active?.scriptURL ??
      (registration as unknown as { scriptURL?: string }).scriptURL ??
      '';

    return script.endsWith(workerUrl);
  });
}

/**
 * The console API, or `null` when this host may not run mocks — in which case
 * a worker left behind from an earlier, allowed deploy is unregistered.
 */
export function createMockrConsole(deps: ConsoleDeps): MockrConsole | null {
  const allowed = isHostAllowed(deps.hostname, [...LOCAL_HOSTS, ...(deps.hosts ?? [])]);

  if (!allowed) {
    const { serviceWorker, workerUrl } = deps;
    if (serviceWorker) {
      void mockrRegistrations(serviceWorker, workerUrl)
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
        .catch(() => { /* nothing to clean up */ });
    }
    deps.storage.removeItem(FLAG);
    deps.storage.removeItem(GROUPS);

    return null;
  }

  return {
    async on(options: TurnOnOptions = {}) {
      const { serviceWorker } = deps;
      if (!serviceWorker) {
        throw new Error('mockr: service workers are unavailable here (needs HTTPS or localhost)');
      }
      const groups = options.groups && options.groups.length > 0 ? [...options.groups] : null;
      // The selection rides on the worker URL: a service worker has no other
      // way to be told what to serve before its first fetch, and a changed URL
      // is also what makes the browser install the new choice.
      const url = groups
        ? `${deps.workerUrl}?groups=${encodeURIComponent(groups.join(','))}`
        : deps.workerUrl;
      await serviceWorker.register(url);
      deps.storage.setItem(FLAG, 'on');
      if (groups) deps.storage.setItem(GROUPS, groups.join(','));
      else deps.storage.removeItem(GROUPS);
      deps.reload();
    },

    async off() {
      const { serviceWorker } = deps;
      if (serviceWorker) {
        const registrations = await mockrRegistrations(serviceWorker, deps.workerUrl);
        await Promise.all(registrations.map((registration) => registration.unregister()));
      }
      deps.storage.removeItem(FLAG);
      deps.storage.removeItem(GROUPS);
      deps.reload();
    },

    status() {
      const groups = deps.storage.getItem(GROUPS);

      return {
        on: deps.storage.getItem(FLAG) === 'on',
        host: deps.hostname,
        allowed,
        groups: groups ? groups.split(',') : null,
        panel: PANEL,
        worker: deps.workerUrl,
      };
    },

    panel() {
      deps.open(PANEL);
    },
  };
}

export interface InstallOptions {
  /** Extra hostnames allowed to run mocks. Local hosts are always allowed. */
  hosts?: readonly string[];
  /** Where the worker script is served. Defaults to `/mockr-sw.js`. */
  workerUrl?: string;
  /** Global to hang the console on. Defaults to `mockr`. */
  globalName?: string;
  /**
   * Also show the in-page switch, for reviewers who would rather not open a
   * devtools console. Off by default — the console API is the smaller surface.
   */
  widget?: boolean;
}

/**
 * Wires the console to the real page globals and exposes it as `window.mockr`.
 * Returns `null` on a host that may not run mocks (and cleans up after any
 * worker still registered there).
 *
 * Call it behind your bundler's dev check too — this is the second gate, not
 * the only one.
 */
export function installMockrConsole(options: InstallOptions = {}): MockrConsole | null {
  const workerUrl = options.workerUrl ?? '/mockr-sw.js';
  const globalName = options.globalName ?? 'mockr';
  const win = globalThis as unknown as Record<string, unknown> & {
    location?: { hostname: string; reload(): void };
    navigator?: Navigator;
    localStorage?: ConsoleStorage;
  };

  if (!win.location) return null;

  const noStorage: ConsoleStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };

  const mockr = createMockrConsole({
    hostname: win.location.hostname,
    hosts: options.hosts,
    workerUrl,
    serviceWorker: win.navigator?.serviceWorker,
    // Private mode and blocked site data both make localStorage throw, and a
    // remembered flag is a convenience, never the source of truth: the worker
    // being registered is.
    storage: (() => {
      try {
        const probe = win.localStorage;
        probe?.getItem(FLAG);

        return probe ?? noStorage;
      } catch {
        return noStorage;
      }
    })(),
    reload: () => win.location!.reload(),
    open: (url) => {
      (globalThis as unknown as { open?: (url: string, target?: string) => unknown }).open?.(url, '_blank');
    },
  });

  if (mockr) win[globalName] = mockr;

  if (mockr && options.widget) {
    const doc = (globalThis as unknown as { document?: Document }).document;
    if (doc?.body) mountMockrWidget(mockr, doc);
  }

  return mockr;
}
