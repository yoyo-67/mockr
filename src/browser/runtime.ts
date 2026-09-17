import { createRequestLog, type RequestLogDraft } from '../request-log.js';
import {
  collectScenarioNames,
  collectScenarioSites,
  createScenarioPins,
  resolveSite,
  siteStates,
} from '../scenario-registry.js';
import { parseQuery } from '../url-utils.js';
import type { PreferenceStore, StoredPreferences } from './preferences.js';
import type {
  EndpointDef,
  EndpointDelay,
  FaultConfig,
  HandlerContext,
  HandlerResult,
  MockrRequest,
  ParseableSchema,
  ScenarioSetup,
} from '../types.js';
import type { HandlerSchemas, Route } from './routes.js';
import {
  buildRoutes,
  fillPartition,
  getOrCreatePartition,
  listCrud,
  paramNames,
  partitionCrud,
  partitionKey,
  recordCrud,
  resetRoute,
} from './routes.js';
import { handleControlRequest } from './control.js';
import { handlePanelRequest } from './panel.js';

/**
 * The mock dispatch with no server under it: one `Request` in, one `Response`
 * out, or `null` for "not mocked" so the caller can go to the network. A
 * service worker is a `fetch` listener over this; a test calls it directly.
 *
 * Runs where `node:http` doesn't exist, so nothing here may reach for the
 * filesystem or a socket. Endpoint forms that need those — `dataFile`, `file`,
 * `ws` — are refused at construction rather than silently skipped.
 *
 * `ctx.forward()` goes to the real network with `fetch`: in a browser the
 * upstream is whatever the app would have talked to anyway, so there is no
 * proxy target to configure.
 */
export interface BrowserRuntimeConfig<TEndpoints = Record<string, unknown>> {
  endpoints?: EndpointDef<TEndpoints>[];
  groups?: ReadonlyArray<ReadonlyArray<EndpointDef<TEndpoints>>>;
  scenarios?: Record<string, (setup: ScenarioSetup<TEndpoints>) => void>;
  /** How many served requests the panel's log keeps. Defaults to the server's 200. */
  logCapacity?: number;
  /**
   * Start with only these groups enabled; everything else begins disabled, so
   * it goes to the real backend until someone turns it on in the panel. Omit
   * to start with every group enabled.
   */
  onlyGroups?: readonly string[];
  /**
   * Where a viewer's own panel choices are remembered between loads. Omit and
   * nothing is remembered — every load starts from the config.
   */
  preferences?: PreferenceStore;
}

export interface BrowserRuntime {
  /** `null` = this request is not mocked; send it to the network. */
  handle(request: Request): Promise<Response | null>;
}

function validate(schemas: HandlerSchemas | undefined, req: MockrRequest): HandlerResult | null {
  if (!schemas) return null;

  for (const slot of ['body', 'query', 'params'] as const) {
    const schema = schemas[slot] as ParseableSchema | undefined;
    if (!schema) continue;
    const result = schema.safeParse((req as unknown as Record<string, unknown>)[slot]);
    if (!result.success) {
      return {
        status: 400,
        body: { error: 'Validation failed', details: result.error.issues ?? result.error.message },
      };
    }
    (req as unknown as Record<string, unknown>)[slot] = result.data;
  }

  return null;
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const text = await request.clone().text();
  if (text === '') return undefined;
  if ((request.headers.get('content-type') ?? '').includes('json')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  return text;
}

function toResponse(handlerResult: HandlerResult, extraHeaders: Record<string, string> = {}): Response {
  if ('file' in handlerResult && handlerResult.file) {
    throw new Error('mockr browser runtime: ctx.file() needs a filesystem');
  }
  const result = handlerResult as Exclude<HandlerResult, { file: true }>;

  const status = 'status' in result && typeof result.status === 'number' ? result.status : 200;
  const headers = new Headers();
  for (const [key, value] of Object.entries(result.headers ?? {})) {
    headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);

  if ('raw' in result && result.raw) {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain');

    return new Response(result.body as string, { status, headers });
  }

  if (result.body === undefined) return new Response(null, { status, headers });

  headers.set('content-type', 'application/json');

  return new Response(JSON.stringify(result.body), { status, headers });
}

/** A fixed delay, or a value drawn from a jitter window — as the server does it. */
function resolveDelay(delay: EndpointDelay): number {
  const ms = typeof delay === 'number' ? delay : delay.min + Math.random() * (delay.max - delay.min);

  return Math.round(ms);
}

export function createBrowserRuntime<TEndpoints = Record<string, unknown>>(
  config: BrowserRuntimeConfig<TEndpoints>,
): BrowserRuntime {
  const defs = [...(config.endpoints ?? []), ...(config.groups ?? []).flat()];
  const routes = buildRoutes(defs);
  if (config.onlyGroups) {
    const picked = new Set(config.onlyGroups);
    for (const route of routes) route.disabled = !picked.has(route.group);
  }
  const requestLog = createRequestLog({ capacity: config.logCapacity });
  const scenarioSites = collectScenarioSites(defs);
  const scenarioNames = collectScenarioNames(scenarioSites);
  const pins = createScenarioPins();
  const configScenarios = config.scenarios ?? {};

  let globalDelay: EndpointDelay | undefined;
  let globalFault: FaultConfig | null = null;
  let globalPin: string | null = null;
  let activeScenario: string | null = null;

  const store = config.preferences;

  function snapshot(): StoredPreferences {
    return {
      disabled: routes.filter((route) => route.disabled).map((route) => route.url),
      globalDelay: globalDelay ?? null,
      globalFault,
      delays: routes
        .filter((route) => route.delay !== undefined)
        .map((route) => ({ url: route.url, delay: route.delay! })),
      faults: routes
        .filter((route) => route.fault !== undefined)
        .map((route) => ({ url: route.url, fault: route.fault! })),
      // Read back through the site list rather than by parsing pin keys: the
      // key format belongs to the scenario registry, not to this snapshot.
      pins: siteStates(scenarioSites, pins)
        .filter((site) => site.pinned !== null)
        .map((site) => ({ url: site.url, method: site.method, name: site.pinned! })),
      globalPin,
      activeScenario,
    };
  }

  function apply(preferences: StoredPreferences): void {
    // Stored choices always describe an older set of mocks than the one running
    // now, so anything that no longer exists is skipped, never an error.
    for (const url of preferences.disabled ?? []) {
      const route = findRoute(url);
      if (route) route.disabled = true;
    }
    for (const { url, delay } of preferences.delays ?? []) {
      const route = findRoute(url);
      if (route) route.delay = delay;
    }
    for (const { url, fault } of preferences.faults ?? []) {
      const route = findRoute(url);
      if (route) route.fault = fault;
    }
    for (const { url, method, name } of preferences.pins ?? []) {
      if (scenarioSites.some((site) => site.url === url && site.method === method)) {
        pins.set(url, method, name);
      }
    }
    if (preferences.globalDelay !== null && preferences.globalDelay !== undefined) {
      globalDelay = preferences.globalDelay;
    }
    globalFault = preferences.globalFault ?? null;
    globalPin = preferences.globalPin ?? null;
    if (preferences.activeScenario) applyScenario(preferences.activeScenario);
  }

  /**
   * One load, awaited by the first request. A blocked or corrupt store is not
   * worth failing a request over — it only means nothing was remembered.
   */
  const restored: Promise<void> = store
    ? store
        .load()
        .then((preferences) => { if (preferences) apply(preferences); })
        .catch(() => { /* nothing remembered */ })
    : Promise.resolve();

  function remember(): void {
    if (!store) return;
    void store.save(snapshot()).catch(() => { /* nothing remembered */ });
  }

  function findRoute(url: string): Route | undefined {
    return routes.find((route) => route.url === url);
  }

  /**
   * The store behind `ctx.endpoint(url)`. For a partitioned store the partition
   * comes from the *current* request's path params (ADR-0002), so a write from
   * another URL lands in the same project's data — and throws rather than
   * guessing when the current request has no such param.
   */
  function storeHandle(url: string, currentParams: Record<string, string> = {}): unknown {
    const route = findRoute(url);
    if (!route) throw new Error(`mockr: no endpoint registered for ${url}`);

    if (route.partitions) {
      const params: Record<string, string> = {};
      for (const name of paramNames(route.url)) {
        const value = currentParams[name];
        if (value === undefined) {
          throw new Error(
            `mockr: cannot resolve partition for ${url} — the current request has no ':${name}' param`,
          );
        }
        params[name] = value;
      }
      const partition = getOrCreatePartition(route, partitionKey(params));
      if (!partition.loaded && !partition.list && !partition.record) {
        // Reached from a handler before any read seeded it: the write owns the
        // store as it is, which is the server's no-empty-latch rule.
        fillPartition(route, partition, typeof route.seed === 'function' ? [] : structuredClone(route.seed));
        partition.loaded = true;
      }
      if (partition.list) return partition.list;
      if (partition.record) return partition.record;
    }

    if (route.list) return route.list;
    if (route.record) return route.record;
    throw new Error(`mockr: endpoint ${url} has no data store`);
  }

  function reset(): void {
    for (const route of routes) resetRoute(route);
    pins.clearAll();
    globalPin = null;
    globalDelay = undefined;
    globalFault = null;
    activeScenario = null;
    requestLog.clear();
    remember();
  }

  function applyScenario(name: string): void {
    for (const route of routes) resetRoute(route);
    const scenarioFn = configScenarios[name] as
      | ((setup: { endpoint: (url: string) => unknown }) => void)
      | undefined;
    scenarioFn?.({ endpoint: (url: string) => storeHandle(url) });
    activeScenario = name;
  }

  function makeContext(request: Request, params: () => Record<string, string>): HandlerContext {
    return {
      endpoint: ((url: string) => storeHandle(url, params())) as HandlerContext['endpoint'],
      forward: (async (patch?: { path?: string; method?: string; headers?: Record<string, string>; body?: unknown }) => {
        const target = patch?.path ? new URL(patch.path, request.url).toString() : request.url;
        const init: RequestInit = { method: patch?.method ?? request.method };
        if (patch?.headers) init.headers = patch.headers;
        if (patch && 'body' in patch) {
          init.body = typeof patch.body === 'string' ? patch.body : JSON.stringify(patch.body);
        } else if (request.method !== 'GET' && request.method !== 'HEAD') {
          init.body = await request.clone().text();
        }
        const res = await fetch(target, init);
        const text = await res.text();
        const headers: Record<string, string> = {};
        res.headers.forEach((value, key) => { headers[key] = value; });
        const isJson = (res.headers.get('content-type') ?? '').includes('json');

        return { status: res.status, headers, body: isJson && text !== '' ? JSON.parse(text) : text };
      }) as HandlerContext['forward'],
      error: (status: number, message?: string) => ({
        status,
        body: message === undefined ? undefined : { error: message },
      }),
      created: (body: unknown) => ({ status: 201, body }),
      noContent: () => ({ status: 204, body: undefined }),
      file: () => {
        throw new Error('mockr browser runtime: ctx.file() needs a filesystem');
      },
    };
  }

  return {
    async handle(request: Request): Promise<Response | null> {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();

      // The panel's own documents and bundle, then the control API: both answer
      // before any mock and are never logged — the panel polling itself must
      // not show up in its own feed.
      const panel = handlePanelRequest(request);
      if (panel) return panel;

      await restored;


      const control = await handleControlRequest(request, {
        routes,
        requestLog,
        scenarioNames,
        scenarioSites,
        pins,
        getActiveScenario: () => activeScenario,
        getGlobalPin: () => globalPin,
        setGlobalPin: (name: string | null) => { globalPin = name; },
        applyScenario,
        getGlobalDelay: () => globalDelay,
        setGlobalDelay: (value) => { globalDelay = value; },
        getGlobalFault: () => globalFault,
        setGlobalFault: (value) => { globalFault = value; },
        reset,
      });
      if (control) {
        if (method !== 'GET' && method !== 'HEAD') remember();

        return control;
      }

      const query = parseQuery(request.url);
      const body = await readBody(request);
      // The params of the endpoint currently dispatching, which is what a
      // partitioned `ctx.endpoint()` resolves against.
      let currentParams: Record<string, string> = {};
      const ctx = makeContext(request, () => currentParams);

      for (const route of routes) {
        if (route.disabled) continue;

        const matched = route.matcher(path);
        const isStorePath =
          route.list !== null && (path === route.url || path.startsWith(route.url + '/'));

        // A partitioned store also answers its `/{id}` item sub-path, matched
        // separately so the id does not get read as a path param.
        let partitionParams: Record<string, string> | null = null;
        let partitionItemId: string | null = null;
        if (route.partitions) {
          if (matched) {
            partitionParams = matched.params as Record<string, string>;
          } else if (route.itemMatcher) {
            const item = route.itemMatcher(path);
            if (item) {
              const params = { ...(item.params as Record<string, string>) };
              partitionItemId = params.__item ?? null;
              delete params.__item;
              partitionParams = params;
            }
          }
        }

        if (!matched && !isStorePath && !partitionParams) continue;
        if (route.method && !route.handlers.has(method) && route.method !== method) continue;

        const handler = route.handlers.get(method);
        const servesByCrud = (route.list || route.record || route.partitions) !== null;
        if (!handler && !servesByCrud) continue;

        const draft = requestLog.begin({
          method,
          path,
          query: url.search.slice(1),
          requestBody: body,
        });
        draft.endpoint = route.url;

        // Delay first, then fault: slow, then broken. A per-route value wins
        // over the global one, never additive (ADR-0001).
        const activeDelay = route.delay ?? globalDelay;
        const extraHeaders: Record<string, string> = {};
        if (activeDelay !== undefined) {
          const ms = resolveDelay(activeDelay);
          if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
          draft.delayMs = ms;
          extraHeaders['X-Mockr-Delay'] = String(ms);
        }

        const activeFault = route.fault ?? globalFault;
        if (activeFault && activeFault.rate > 0 && Math.random() < activeFault.rate) {
          const faultBody = activeFault.body ?? { error: 'Injected fault' };
          draft.source = 'fault';
          draft.responseBody = faultBody;
          const response = toResponse(
            { status: activeFault.status ?? 500, body: faultBody },
            { ...extraHeaders, 'X-Mockr-Fault': 'injected' },
          );
          requestLog.finish(draft, response.status);

          return response;
        }

        // A pin is a default, never an override: an explicit header or
        // `?_scenario=` on the request still wins (ADR-0003).
        const requested = request.headers.get('x-mockr-scenario') ?? query._scenario;
        const resolved = resolveSite(scenarioSites, { url: route.url, method });
        const pinned = resolved.site ? pins.get(resolved.site.url, resolved.site.method) : undefined;
        const scenario = (typeof requested === 'string' ? requested : undefined) ?? pinned ?? globalPin ?? undefined;

        const params = (partitionParams ?? matched?.params ?? {}) as Record<string, string>;
        currentParams = params;

        const req: MockrRequest = {
          method,
          path,
          params,
          query,
          headers: Object.fromEntries(request.headers.entries()),
          body,
          ...(scenario === undefined ? {} : { scenario }),
        };

        let result: HandlerResult | null = null;

        if (handler) {
          result = validate(route.schemas.get(method), req) ?? (await handler(req, ctx));
        } else if (route.partitions && partitionParams) {
          const partition = getOrCreatePartition(route, partitionKey(partitionParams));
          if (!partition.loaded) {
            // A read seeds the partition; a write before any read latches
            // ownership without loading (that write owns the store as it is).
            if (method === 'GET' || method === 'HEAD') {
              partition.loading ??= (async () => {
                const seed = route.seed;
                const value = typeof seed === 'function'
                  ? await (seed as (r: MockrRequest, c: HandlerContext) => unknown)(req, ctx)
                  : structuredClone(seed);
                fillPartition(route, partition, value);
                partition.loaded = true;
              })().finally(() => { partition.loading = null; });
              await partition.loading;
            } else {
              const seed = route.seed;
              fillPartition(route, partition, typeof seed === 'function' ? [] : structuredClone(seed));
              partition.loaded = true;
            }
          }

          result = partitionCrud(route, partition, method, partitionItemId, body);
        } else {
          if (route.load && !route.loaded) {
            // The loader seeds the store once; a write before any read latches
            // ownership without loading (that write owns the store as it is).
            if (method === 'GET' || method === 'HEAD') {
              route.loading ??= (async () => {
                const loaded = await route.load!(req, ctx);
                if (route.list) route.list.data = loaded as Record<string, unknown>[];
                else route.record?.replace(loaded as object);
                route.loaded = true;
              })().finally(() => { route.loading = null; });
              await route.loading;
            } else {
              route.loaded = true;
            }
          }

          result = route.list
            ? listCrud(route, method, path, body)
            : recordCrud(route, method, path, body);
        }

        if (!result) continue;

        const response = toResponse(result, extraHeaders);
        draft.source = 'mock';
        draft.responseBody = 'body' in result ? (result as { body: unknown }).body : undefined;
        requestLog.finish(draft, response.status);

        return response;
      }

      return null;
    },
  };
}

export type { Route } from './routes.js';
export type { RequestLogDraft };
