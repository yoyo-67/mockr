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
 *
 * Mock files that the worker imports should take `mockGroup` from here, not
 * from the package root: the root also exports `mockr()`, which pulls the node
 * server — and `node:http` with it — into a bundle that cannot have it. The
 * builder itself is the same module either way, so a mock file importing from
 * here still works under the node server.
 */

export { mockGroup, type MockGroup, type MockGroupOptions } from '../mock-group.js';
export { handler, isHandlerSpec, type HandlerSpec } from '../handler.js';
export { endpoints } from '../endpoints-helper.js';
export type {
  EndpointDef,
  EndpointDelay,
  FaultConfig,
  HandlerContext,
  HandlerResult,
  MockrRequest,
  ParseableSchema,
  ScenarioSetup,
} from '../types.js';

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
