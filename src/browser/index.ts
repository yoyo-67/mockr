/**
 * mockr in the browser — the same mocks, served by a service worker instead of
 * a node server.
 *
 * Two halves. In the worker script:
 *
 *     import { startMockrWorker } from '@yoyo-org/mockr/browser';
 *     import { groups } from './mocks';
 *
 *     startMockrWorker({ groups, hosts: ['*.dev.example.com'] });
 *
 * And in the app, dev builds only:
 *
 *     import { installMockrConsole } from '@yoyo-org/mockr/browser';
 *
 *     if (process.env.NODE_ENV !== 'production') {
 *       installMockrConsole({ hosts: ['*.dev.example.com'], widget: true });
 *     }
 *
 * Nothing is intercepted until someone opts in with `mockr.on()`, and the
 * control panel is then served by the worker at `/__mockr/`.
 */

export { createBrowserRuntime, type BrowserRuntime, type BrowserRuntimeConfig } from './runtime.js';
export { startMockrWorker, type MockrWorkerConfig, type WorkerGlobalLike } from './service-worker.js';
export {
  createMockrConsole,
  installMockrConsole,
  type ConsoleDeps,
  type ConsoleStorage,
  type InstallOptions,
  type MockrConsole,
  type MockrStatus,
  type TurnOnOptions,
} from './client.js';
export { mountMockrWidget } from './widget.js';
export {
  createCachePreferences,
  createMemoryPreferences,
  type PreferenceStore,
  type StoredPreferences,
} from './preferences.js';
export { LOCAL_HOSTS, isHostAllowed } from './host-policy.js';
