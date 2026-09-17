import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type {
  MockrConfig,
  MockrServer,
  MockrRequest,
  HandlerResult,
  FileResult,
  Middleware,
  HandlerContext,
  ParseableSchema,
  EndpointDelay,
  EndpointDef,
} from './types.js';
import type { EndpointHandle } from './endpoint-handle.js';
import { writeJsonFile } from './json-file.js';
import { createListHandle } from './list-handle.js';
import { createRecordHandle, type RecordHandle } from './record-handle.js';
import { createRequestLog, type RequestLogDraft } from './request-log.js';
import { handleRuntimeControl } from './control-runtime.js';
import { createEndpointHandle } from './endpoint-handle.js';
import { isHandlerSpec } from './handler.js';
import { isWsSpec } from './ws.js';
import { createWsRuntime, closeAllClients, type WsRuntime } from './ws-runtime.js';
import { isFileRef, getFilePath } from './file.js';
import { createMatcher } from './router.js';
import { createRecorder, type Recorder } from './recorder.js';
import { createMemorySessionStore, type MemorySessionStore } from './memory-session.js';
import { parseQuery, getPath, getQueryString, readBody, parseBody, sendJson, sendRaw, sendFile } from './http-utils.js';
import { handleControlRoute, type InternalEndpoint, type DataPartition } from './control-routes.js';
import { validateConfig, formatErrors, checkDelayValue } from './config-validator.js';
import {
  collectScenarioNames,
  collectScenarioSites,
  createScenarioPins,
  resolveSite,
  siteStates,
  groupOf,
} from './scenario-registry.js';
import { createDataFileWatcher } from './data-file-watcher.js';
import { lintEndpoints } from './lint.js';

/**
 * Warn at boot when a list endpoint's items lack the configured `idKey`.
 * Default fallback (array index) is preserved; the warning surfaces the
 * silent fallback so junior devs don't debug for hours.
 */
function warnIfMissingIdKey(url: string, data: unknown, idKey: string): void {
  if (!Array.isArray(data) || data.length === 0) return;
  const hasKey = data.some(
    (item) => item != null && typeof item === 'object' && idKey in item,
  );
  if (!hasKey) {
    console.warn(
      `mockr: endpoint ${url} — idKey '${idKey}' not found on items, ` +
        `defaulting to array index. Set idKey explicitly or add the field to your data.`,
    );
  }
}

function parseCli(): {
  tui?: boolean;
  port?: number;
  proxy?: string;
  target?: string;
  recorder?: boolean;
  verify?: boolean;
} {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        tui: { type: 'boolean' },
        port: { type: 'string' },
        proxy: { type: 'string' },
        target: { type: 'string' },
        recorder: { type: 'boolean' },
        verify: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: false,
    });
    if (values.help) {
      console.log(`mockr — Mock API server for frontend prototyping

Usage:
  npx tsx <server-file.ts> [options]

Options:
  --port <number>   Port to listen on (overrides the port in your config)
  --proxy <url>     Proxy unmatched requests to this URL
  --target <name>   Select a named entry from proxy.targets as the proxy target
  --tui             Enable the terminal UI
  --recorder        Enable the recorder (record & map network traffic)
  --verify          Check served responses against their responseSchema
  --help, -h        Show this help message`);
      process.exit(0);
    }
    return {
      tui: values.tui as boolean | undefined,
      port: values.port ? Number(values.port) : undefined,
      proxy: values.proxy as string | undefined,
      target: values.target as string | undefined,
      recorder: values.recorder as boolean | undefined,
      verify: values.verify as boolean | undefined,
    };
  } catch {
    return {};
  }
}

export async function mockr<TEndpoints = Record<string, unknown>>(
  config: MockrConfig<TEndpoints> = {},
): Promise<MockrServer<TEndpoints>> {
  // Flatten `groups` (each a `mockGroup().done()` array) into `endpoints` so
  // validation and registration walk a single list.
  if (config.groups && config.groups.length > 0) {
    config = {
      ...config,
      endpoints: [...(config.endpoints ?? []), ...config.groups.flatMap((g) => [...g])],
      groups: undefined,
    };
  }

  // Boot-time validation — throws aggregated error on bad config before any I/O.
  const validation = validateConfig(config as MockrConfig<any>);
  if (!validation.valid) {
    throw new Error(formatErrors(validation.errors));
  }

  // Startup lint — non-fatal warnings (e.g. routes shadowed by an earlier catch-all).
  for (const warning of lintEndpoints(config.endpoints || [])) {
    console.warn(`mockr lint: ${warning}`);
  }

  // CLI args override config
  const cli = parseCli();
  if (cli.verify !== undefined) config = { ...config, verify: cli.verify };
  if (cli.tui !== undefined) config = { ...config, tui: cli.tui };
  if (cli.port !== undefined) config = { ...config, port: cli.port };
  if (cli.target !== undefined && cli.proxy !== undefined) {
    throw new Error(
      `mockr: --target and --proxy are mutually exclusive. ` +
        `Pass either --target <name> (resolved against proxy.targets) or --proxy <url>, not both.`,
    );
  }
  if (cli.target !== undefined) {
    const targets = config.proxy?.targets;
    if (!targets || Object.keys(targets).length === 0) {
      throw new Error(
        `mockr: --target ${cli.target} requires proxy.targets in your mockr config. ` +
          `Add a \`proxy: { targets: { ${cli.target}: 'https://...' } }\` block.`,
      );
    }
    if (!(cli.target in targets)) {
      const valid = Object.keys(targets).join(', ');
      throw new Error(
        `mockr: --target ${cli.target} is not a known proxy target. Valid targets: ${valid}.`,
      );
    }
    config = { ...config, proxy: { ...config.proxy, target: targets[cli.target] } };
  }
  if (cli.proxy !== undefined) config = { ...config, proxy: { ...config.proxy, target: cli.proxy } };
  if (cli.recorder) config = { ...config, recorder: config.recorder ?? {} };

  // Initialize recorder
  const recorderEnabled = !!config.recorder;
  let recorder: Recorder | null = null;
  const mocksDir = resolve(config.recorder?.mocksDir ?? 'mocks');

  const serverFile = config.recorder?.serverFile ? resolve(config.recorder.serverFile) : null;

  if (recorderEnabled) {
    const sessionsDir = config.recorder?.sessionsDir ?? resolve('sessions');
    recorder = createRecorder({ sessionsDir });
  }

  const endpoints: InternalEndpoint[] = [];
  const middlewares: Middleware[] = [...(config.middleware || [])];
  /**
   * Runtime global delay set over HTTP (`PUT /__mockr/delay`). The controllable
   * twin of the `delay()` middleware: applies to every request that is not a
   * control route, and is overridden by a matched per-route delay (never
   * additive, same rule as ADR-0001). `undefined` = unset.
   */
  let runtimeGlobalDelay: EndpointDelay | undefined;
  /** Runtime global fault injection set over HTTP (`PUT /__mockr/fault`). */
  let runtimeGlobalFault: import('./types.js').FaultConfig | null = null;
  /** Ring buffer behind `/__mockr/requests` and its SSE stream. */
  const requestLog = createRequestLog();
  const scenarios = config.scenarios || {};
  // Per-request scenario names declared across every verb spec, in declaration
  // order. Collected from the defs (not the live endpoints) because the
  // single-verb shape stores its spec as `handler` and the multi-verb shape as
  // `methods` — both carry `scenarioNames` from the `mockGroup()` builder.
  // Every scenario-declaring site (url + verb + names + group), built once at boot.
  const scenarioSites = collectScenarioSites(config.endpoints || []);
  const requestScenarioNames = collectScenarioNames(scenarioSites);
  // Per-site pins — many at once, keyed by the declaring url+verb, applied at
  // dispatch once the matched endpoint is known. See ADR-0003.
  const scenarioPins = createScenarioPins();
  // Name pinned via `POST /__mockr/request-scenario { name }`, injected as the
  // `x-mockr-scenario` header on requests that select no scenario themselves.
  // Falls back behind a site's own pin.
  let pinnedRequestScenario: string | null = null;
  const dataFileWatcher = createDataFileWatcher();
  const memorySessions: MemorySessionStore = createMemorySessionStore();
  let proxyEnabled = !!config.proxy;
  let proxyTarget = config.proxy?.target ?? null;
  const proxyTargets = config.proxy?.targets ?? null;
  const proxyHeaders = config.proxy?.headers ?? null;
  // Edge mode: mockr is the origin the browser talks to (hosted mock server),
  // not a hop behind a dev server. See handleProxy for what it changes.
  const proxyEdge = config.proxy?.edge === true;
  let activeScenarioName: string | null = null;

  // Per-endpoint record handles (for `data: T` non-array endpoints).
  // Stored separately so `server.endpoint()` returns the same instance the
  // request handler reads from.
  const recordHandles = new Map<InternalEndpoint, RecordHandle<object>>();

  // Per-endpoint WS runtimes. Indexed by InternalEndpoint so URL/matcher
  // lookups go through the shared `endpoints[]` walk; the upgrade handler
  // dereferences `ep.wsRuntime` after a matcher hit.
  const wsRuntimes = new Set<WsRuntime>();

  function pushDataEndpoint(
    url: string | RegExp,
    matcher: ReturnType<typeof createMatcher>,
    method: string | undefined,
    initial: unknown,
    idKey: string,
    filePath?: string,
  ): InternalEndpoint {
    const ep: InternalEndpoint = {
      url,
      method,
      matcher,
      listHandle: null,
      staticBody: undefined,
      staticResponse: { status: 200, headers: {}, body: undefined },
      activeHandler: null,
      idKey,
      isData: true,
      isHandler: false,
      isStatic: false,
      handlerFn: null,
      schemas: null,
      disabled: false,
      filePath,
    };
    if (Array.isArray(initial)) {
      ep.listHandle = createListHandle(initial as Record<string, unknown>[], { idKey, writeJsonFile });
    } else if (typeof initial === 'object' && initial !== null) {
      recordHandles.set(ep, createRecordHandle(initial as object));
    } else {
      // Primitive `data` — treat as static body (no mutation handle).
      ep.isData = false;
      ep.isStatic = true;
      ep.staticBody = initial;
      ep.staticResponse = { status: 200, headers: {}, body: initial };
    }
    endpoints.push(ep);
    return ep;
  }

  // Load fixture file
  if (config.fixtureFile) {
    const fixtureFilePath = resolve(config.fixtureFile);
    const raw = await readFile(fixtureFilePath, 'utf-8');
    const fixtures = JSON.parse(raw) as Record<string, unknown>;
    for (const [url, value] of Object.entries(fixtures)) {
      if (Array.isArray(value)) {
        pushDataEndpoint(url, createMatcher(url), undefined, value, 'id', fixtureFilePath);
      } else {
        endpoints.push({
          url,
          matcher: createMatcher(url),
          listHandle: null,
          staticBody: value,
          staticResponse: { status: 200, headers: {}, body: value },
          activeHandler: null,
          idKey: 'id',
          isData: false,
          isHandler: false,
          isStatic: true,
          handlerFn: null,
          schemas: null,
          disabled: false,
          filePath: fixtureFilePath,
        });
      }
    }
  }

  // Process endpoint definitions
  for (const def of config.endpoints || []) {
    const urlStr = typeof def.url === 'string' ? def.url : def.url.source;
    const matcher = createMatcher(def.url);
    // Everything this def pushes belongs to the def's group, so the panel can
    // section routes by the name `mockGroup(name, …)` declared rather than by a
    // segment guessed from the URL.
    const firstEndpointOfDef = endpoints.length;

    if ('data' in def && def.data !== undefined) {
      const key = def.idKey || 'id';
      warnIfMissingIdKey(urlStr, def.data, key);
      const ep = pushDataEndpoint(def.url, matcher, def.method, def.data, key);
      if (def.load) { ep.load = def.load as InternalEndpoint['load']; ep.hydrated = false; }
      // ADR-0002: a data URL with path params is partitioned — one owned store
      // per resolved param-set. Drop the single handle pushDataEndpoint made and
      // route through `ep.partitions` instead.
      if (typeof def.url === 'string' && /[:*]/.test(def.url)) {
        ep.partitions = new Map();
        ep.itemMatcher = createMatcher(def.url.replace(/\/?$/, '') + '/:__item');
        ep.seed = def.data;
        ep.listHandle = null;
        recordHandles.delete(ep);
      }
      if (def.methods) ep.methods = def.methods as InternalEndpoint['methods'];
      if ('delay' in def && def.delay !== undefined) {
        ep.delay = def.delay;
        ep.baselineDelay = def.delay;
      }
    } else if ('dataFile' in def && def.dataFile !== undefined) {
      // Load initial data once, then keep it in memory. A file watcher
      // refreshes the handle's data when the JSON file changes on disk
      // (reset semantics: in-memory mutations are dropped on reload).
      // `dataFile` may be a plain string path or a typed `FileRef` produced
      // by `file<T>('./x.json')`.
      const rawPath = isFileRef(def.dataFile) ? getFilePath(def.dataFile) : def.dataFile;
      const filePath = resolve(rawPath);
      const raw = await readFile(filePath, 'utf-8');
      const fileData = JSON.parse(raw);
      const key = def.idKey || 'id';
      warnIfMissingIdKey(urlStr, fileData, key);
      const ep = pushDataEndpoint(def.url, matcher, def.method, fileData, key, filePath);
      ep.filePath = filePath;
      if (def.methods) ep.methods = def.methods as InternalEndpoint['methods'];
      if ('delay' in def && def.delay !== undefined) {
        ep.delay = def.delay;
        ep.baselineDelay = def.delay;
      }

      // Hot-reload: update handle when the file changes.
      dataFileWatcher.register(filePath, (newData: unknown) => {
        if (Array.isArray(newData)) {
          if (!ep.listHandle) ep.listHandle = createListHandle(newData as Record<string, unknown>[], { idKey: key, writeJsonFile });
          else ep.listHandle.replaceData(newData as Record<string, unknown>[]);
        } else if (typeof newData === 'object' && newData !== null) {
          ep.staticBody = newData;
          ep.staticResponse = { status: 200, headers: {}, body: newData };
          const rec = recordHandles.get(ep);
          if (rec) rec.replace(newData as object);
          else recordHandles.set(ep, createRecordHandle(newData as object));
        } else {
          // Primitive — treat as static body.
          ep.staticBody = newData;
          ep.staticResponse = { status: 200, headers: {}, body: newData };
        }
      });
    } else if ('handler' in def && def.handler !== undefined) {
      const h = def.handler;
      const isSpec = isHandlerSpec(h);
      const handlerFn = (isSpec ? h.fn : h) as InternalEndpoint['handlerFn'];
      const schemas: InternalEndpoint['schemas'] = isSpec
        ? { body: h.body, query: h.query, params: h.params }
        : null;
      const handlerEp: InternalEndpoint = {
        url: def.url,
        method: def.method,
        matcher,
        listHandle: null,
        staticBody: undefined,
        staticResponse: { status: 200, headers: {}, body: undefined },
        activeHandler: handlerFn,
        idKey: 'id',
        isData: false,
        isHandler: true,
        isStatic: false,
        handlerFn,
        schemas,
        disabled: false,
      };
      if ('delay' in def && def.delay !== undefined) {
        handlerEp.delay = def.delay;
        handlerEp.baselineDelay = def.delay;
      }
      endpoints.push(handlerEp);
    } else if ('ws' in def && def.ws !== undefined) {
      // WebSocket endpoint. The HTTP request path is never invoked for these —
      // dispatch happens through the `upgrade` event on the http server below.
      const runtime = createWsRuntime(def.ws);
      const ep: InternalEndpoint = {
        url: def.url,
        matcher,
        listHandle: null,
        staticBody: undefined,
        staticResponse: { status: 200, headers: {}, body: undefined },
        activeHandler: null,
        idKey: 'id',
        isData: false,
        isHandler: false,
        isStatic: false,
        handlerFn: null,
        schemas: null,
        disabled: false,
        wsRuntime: runtime,
      };
      endpoints.push(ep);
      wsRuntimes.add(runtime);
    } else if ('methods' in def && def.methods !== undefined) {
      // Standalone `methods` form — no data store, all verbs explicit. Per-verb
      // dispatch happens in the request handler via `ep.methods`.
      const methodsEp: InternalEndpoint = {
        url: def.url,
        matcher,
        listHandle: null,
        staticBody: undefined,
        staticResponse: { status: 200, headers: {}, body: undefined },
        activeHandler: null,
        idKey: 'id',
        isData: false,
        isHandler: true,
        isStatic: false,
        handlerFn: null,
        schemas: null,
        disabled: false,
        methods: def.methods as InternalEndpoint['methods'],
      };
      if ('delay' in def && def.delay !== undefined) {
        methodsEp.delay = def.delay;
        methodsEp.baselineDelay = def.delay;
      }
      endpoints.push(methodsEp);
    } else if ('file' in def && (def as { file?: unknown }).file !== undefined) {
      // Static file-serve form: `{ url, file }`. Registered as a handler that
      // returns a file result, reusing the streaming/Range `sendFile` path.
      const filePath = resolve((def as { file: string }).file);
      const fileFn = (() => ({ file: true as const, path: filePath })) as InternalEndpoint['handlerFn'];
      const fileEp: InternalEndpoint = {
        url: def.url,
        method: def.method,
        matcher,
        listHandle: null,
        staticBody: undefined,
        staticResponse: { status: 200, headers: {}, body: undefined },
        activeHandler: fileFn,
        idKey: 'id',
        isData: false,
        isHandler: true,
        isStatic: false,
        handlerFn: fileFn,
        schemas: null,
        disabled: false,
      };
      if ('delay' in def && (def as { delay?: EndpointDelay }).delay !== undefined) {
        fileEp.delay = (def as { delay?: EndpointDelay }).delay;
        fileEp.baselineDelay = (def as { delay?: EndpointDelay }).delay;
      }
      endpoints.push(fileEp);
    }
    // No `body` / `response` shorthand — use `data: T` (record) for static
    // payloads, or `handler` for custom status/headers.
    void urlStr;

    const group = groupOf(def as { url: unknown; group?: string });
    for (let i = firstEndpointOfDef; i < endpoints.length; i++) endpoints[i].group = group;
  }

  // Contract-drift checks: (matcher, verb) -> response schema, collected from
  // any def carrying `responseSchemas`. Used by the post-response verify pass.
  const verifyChecks: { matcher: ReturnType<typeof createMatcher>; method: string; url: string; schema: ParseableSchema }[] = [];
  for (const def of config.endpoints || []) {
    const rs = (def as { responseSchemas?: Partial<Record<string, ParseableSchema>> }).responseSchemas;
    if (!rs) continue;
    const m = createMatcher(def.url);
    const defUrl = typeof def.url === 'string' ? def.url : def.url.source;
    for (const [verb, schema] of Object.entries(rs)) {
      if (schema) verifyChecks.push({ matcher: m, method: verb, url: defUrl, schema });
    }
  }

  /**
   * Apply a Proxy that exposes `setDelay` / `delay` on top of any base handle.
   * The Proxy intercepts those two property names and delegates everything
   * else to the base — preserving the original handle's full surface
   * (`.data`, `.findById`, `.set`, etc.) while adding runtime delay control.
   */
  function wrapWithDelayControl<H extends object>(ep: InternalEndpoint, base: H): H {
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'setDelay') {
          return (value: EndpointDelay | null) => mutateEndpointDelay(ep, value);
        }
        if (prop === 'delay') {
          return ep.delay ?? null;
        }
        // Re-arm a hydrated store: reset() clears the latch so the next read
        // re-runs the loader (then restores the baseline as usual).
        if (prop === 'reset' && ep.load) {
          return () => {
            ep.hydrated = false;
            ep.hydrating = null;
            (target as { reset: () => void }).reset();
          };
        }
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) {
        if (prop === 'setDelay' || prop === 'delay') return true;
        return Reflect.has(target, prop);
      },
    });
  }

  function mutateEndpointDelay(ep: InternalEndpoint, value: EndpointDelay | null): void {
    if (ep.wsRuntime) {
      throw new Error("'delay' is not allowed on WS endpoints");
    }
    if (value === null) {
      ep.delay = undefined;
      return;
    }
    const err = checkDelayValue(value);
    if (err) throw new Error(err);
    ep.delay = value;
  }

  /** Pick the right kind of public handle for an endpoint. */
  function getEndpointHandleFor(ep: InternalEndpoint): EndpointHandle<unknown> | null {
    if (ep.wsRuntime) return wrapWithDelayControl(ep, ep.wsRuntime.handle as object) as unknown as EndpointHandle<unknown>;
    if (ep.listHandle) return wrapWithDelayControl(ep, ep.listHandle as object) as unknown as EndpointHandle<unknown>;
    const rec = recordHandles.get(ep);
    if (rec) return wrapWithDelayControl(ep, rec as object) as unknown as EndpointHandle<unknown>;
    return null;
  }

  /**
   * Admin handle for a partitioned endpoint accessed without a request (e.g.
   * `server.endpoint(url)`). `reset()` re-arms every partition; data access
   * throws — there's no request to pick a partition from (ADR-0002).
   */
  function partitionAdminHandle(ep: InternalEndpoint, url: string): EndpointHandle<unknown> {
    const ambiguous = () => {
      throw new Error(
        `Endpoint '${url}' is partitioned (${ep.partitions!.size} partition(s)); can't resolve one without a request. ` +
          `Access it inside a handler via ctx.endpoint(url), or use reset() to clear all partitions.`,
      );
    };
    return new Proxy({} as EndpointHandle<unknown>, {
      get(_t, prop) {
        if (prop === 'reset') return () => ep.partitions!.clear();
        if (prop === 'setDelay') return (v: EndpointDelay | null) => mutateEndpointDelay(ep, v);
        if (prop === 'delay') return ep.delay ?? null;
        return ambiguous();
      },
    });
  }

  // Endpoint lookup for handlers
  function getEndpointHandle(url: string): EndpointHandle<unknown> {
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : ep.url.source;
      if (epUrl === url) {
        if (ep.partitions) return partitionAdminHandle(ep, url);
        const handle = getEndpointHandleFor(ep);
        if (handle) return handle;
        throw new Error(`Endpoint '${url}' has no data handle (it is a handler-only or static endpoint).`);
      }
    }
    throw new Error(`Endpoint not found: ${url}`);
  }

  // ADR-0002: in-request `ctx.endpoint(url)` for a partitioned data endpoint
  // resolves the partition from the CURRENT request's path params, so a
  // cross-endpoint write (different URL, same `:projectId`) hits the same store.
  function resolveEndpointHandle(
    url: string,
    currentParams: Record<string, string>,
    ctx: HandlerContext,
  ): EndpointHandle<unknown> {
    const ep = endpoints.find((e) => (typeof e.url === 'string' ? e.url : e.url.source) === url);
    if (!ep) throw new Error(`Endpoint not found: ${url}`);
    if (!ep.partitions) return getEndpointHandle(url);

    const resolved: Record<string, string> = {};
    for (const name of paramNames(url)) {
      const v = currentParams[name];
      if (v === undefined) {
        throw new Error(`ctx.endpoint('${url}'): cannot resolve partition — path param ':${name}' is not in the current request.`);
      }
      resolved[name] = v;
    }
    const part = getOrCreatePartition(ep, partitionKey(resolved));
    if (!part.hydrated) {
      // Seed synchronously: clone a static seed, or run a sync loader. An async
      // loader can't be awaited here — require a read (GET) to seed it first.
      if (!ep.load) {
        fillPartition(ep, part, structuredClone(ep.seed));
        part.hydrated = true;
      } else {
        const result = (ep.load as (r: MockrRequest, c: HandlerContext) => unknown)(
          { ...({} as MockrRequest), params: resolved } as MockrRequest, ctx,
        );
        if (result instanceof Promise) {
          throw new Error(`ctx.endpoint('${url}'): partition not seeded and its loader is async — read the endpoint (GET) before this cross-endpoint write.`);
        }
        fillPartition(ep, part, result);
        part.hydrated = true;
      }
    }
    const handle = part.listHandle ?? part.recordHandle;
    if (!handle) throw new Error(`Endpoint '${url}' has no data handle.`);
    return wrapWithDelayControl(ep, handle as object) as unknown as EndpointHandle<unknown>;
  }

  /**
   * Build a scenario-flavored handle on top of an endpoint's underlying
   * handle. Adds a writable `handler` slot that mutates `ep.activeHandler`,
   * so old-style `s.endpoint(url).handler = fn` keeps working until issue 009
   * lands declarative scenarios.
   */
  function buildScenarioHandle(ep: InternalEndpoint, base: EndpointHandle<unknown>) {
    return new Proxy(base as object, {
      get(target, prop, receiver) {
        if (prop === 'handler') return ep.activeHandler;
        return Reflect.get(target, prop, receiver);
      },
      set(target, prop, value, receiver) {
        if (prop === 'handler') {
          ep.activeHandler = value as InternalEndpoint['activeHandler'];
          return true;
        }
        return Reflect.set(target, prop, value, receiver);
      },
      has(target, prop) {
        if (prop === 'handler') return true;
        return Reflect.has(target, prop);
      },
    }) as EndpointHandle<unknown>;
  }

  function findEndpointByUrl(url: string): InternalEndpoint | undefined {
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : ep.url.source;
      if (epUrl === url) return ep;
    }
    return undefined;
  }

  /**
   * Everything a reset restores: endpoint stores, swapped handlers, per-route
   * delay/fault, scenario pins and the runtime global delay/fault. Shared by
   * `server.reset()` and `POST /__mockr/reset` so the two can never drift.
   */
  function resetAll() {
    for (const ep of endpoints) {
      if (ep.listHandle) ep.listHandle.reset();
      const rec = recordHandles.get(ep);
      if (rec) rec.reset();
      ep.activeHandler = ep.handlerFn;
      ep.delay = ep.baselineDelay;
      ep.fault = undefined;
    }
    scenarioPins.clearAll();
    pinnedRequestScenario = null;
    runtimeGlobalDelay = undefined;
    runtimeGlobalFault = null;
  }

  // Scenarios
  function applyScenario(name: string) {
    // Drop existing ws connections so old per-connection state does not leak
    // into the new scenario. Clients reconnect, get fresh `initialState()`.
    if (wsRuntimes.size > 0) closeAllClients(wsRuntimes, 1012, 'scenario switch');
    for (const ep of endpoints) {
      if (ep.listHandle) ep.listHandle.reset();
      const rec = recordHandles.get(ep);
      if (rec) rec.reset();
      ep.activeHandler = ep.handlerFn;
      ep.delay = ep.baselineDelay;
    }
    const scenarioFn = scenarios[name] as ((s: { endpoint: (url: string) => unknown }) => void) | undefined;
    if (scenarioFn) {
      const setup = {
        endpoint: (url: string) => {
          const ep = findEndpointByUrl(url);
          if (!ep) throw new Error(`Endpoint not found: ${url}`);
          const base = getEndpointHandleFor(ep);
          if (!base) throw new Error(`Endpoint '${url}' has no data handle.`);
          return buildScenarioHandle(ep, base);
        },
      };
      scenarioFn(setup);
    }
    activeScenarioName = name;
  }

  // Coerce an arbitrary parsed body to a plain object for CRUD mutation. A
  // client can send any JSON value (string/number/array/bool); only a non-array
  // object is a usable record — anything else becomes an empty object rather
  // than crashing the `in` operator / spread downstream.
  function asCrudObject(body: unknown): Record<string, unknown> {
    return body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  }

  // Data CRUD (list endpoints)
  function handleListCrud(ep: InternalEndpoint, method: string, path: string, body: unknown): HandlerResult | null {
    const list = ep.listHandle;
    if (!list) return null;
    const epUrl = typeof ep.url === 'string' ? ep.url : null;
    if (!epUrl) return null;
    const isExactMatch = path === epUrl;
    const subPath = !isExactMatch && path.startsWith(epUrl + '/') ? path.slice(epUrl.length + 1) : null;

    if (method === 'GET' && isExactMatch) return { status: 200, body: list.data };
    if (method === 'GET' && subPath) {
      const item = list.findById(subPath);
      return item ? { status: 200, body: item } : { status: 404, body: { error: 'Not found' } };
    }
    if (method === 'POST' && isExactMatch) {
      const item = asCrudObject(body);
      if (!(ep.idKey in item) || item[ep.idKey] == null) item[ep.idKey] = list.nextId();
      return { status: 201, body: list.insert(item) };
    }
    if (method === 'PUT' && subPath) {
      if (!list.findById(subPath)) return { status: 404, body: { error: 'Not found' } };
      return { status: 200, body: list.update(subPath, asCrudObject(body)) };
    }
    if (method === 'PATCH' && subPath) {
      if (!list.findById(subPath)) return { status: 404, body: { error: 'Not found' } };
      return { status: 200, body: list.update(subPath, asCrudObject(body)) };
    }
    if (method === 'DELETE' && subPath) {
      return list.remove(subPath) ? { status: 200, body: { deleted: true } } : { status: 404, body: { error: 'Not found' } };
    }
    return null;
  }

  // Record CRUD (single-object data endpoints)
  function handleRecordCrud(ep: InternalEndpoint, method: string, path: string, body: unknown): HandlerResult | null {
    const rec = recordHandles.get(ep);
    if (!rec) return null;
    const epUrl = typeof ep.url === 'string' ? ep.url : null;
    if (!epUrl || path !== epUrl) return null;

    if (method === 'GET') return { status: 200, body: rec.data };
    if (method === 'PATCH' && body && typeof body === 'object') {
      rec.set(body as Partial<object>);
      return { status: 200, body: rec.data };
    }
    if (method === 'PUT' && body && typeof body === 'object') {
      rec.replace(body as object);
      return { status: 200, body: rec.data };
    }
    if (method === 'DELETE') {
      rec.replace({});
      return { status: 200, body: { deleted: true } };
    }
    return null;
  }

  // ---- ADR-0002: partitioned data stores -----------------------------------

  /** Stable key for a resolved param-set (order-independent). */
  function partitionKey(params: Record<string, string>): string {
    return Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  }

  /** Param names declared in a `:name` URL pattern. */
  function paramNames(pattern: string): string[] {
    return (pattern.match(/:([A-Za-z0-9_]+)/g) || []).map((s) => s.slice(1));
  }

  function getOrCreatePartition(ep: InternalEndpoint, key: string): DataPartition {
    let part = ep.partitions!.get(key);
    if (!part) {
      part = { listHandle: null, recordHandle: null, hydrated: false, hydrating: null };
      ep.partitions!.set(key, part);
    }
    return part;
  }

  /** Build a partition's handle from a seed value, choosing list vs record by shape. */
  function fillPartition(ep: InternalEndpoint, part: DataPartition, value: unknown): void {
    if (Array.isArray(value)) {
      part.listHandle = createListHandle(value as Record<string, unknown>[], { idKey: ep.idKey, writeJsonFile });
    } else if (value && typeof value === 'object') {
      part.recordHandle = createRecordHandle(value as object);
    } else {
      // primitive seed — wrap as a record so there is always a handle
      part.recordHandle = createRecordHandle({ value } as object);
    }
  }

  /** Ensure a partition is seeded (loader once, or a fresh clone of the static seed). */
  async function ensurePartitionSeeded(
    ep: InternalEndpoint,
    part: DataPartition,
    fakeReq: MockrRequest,
    ctx: HandlerContext,
    isRead: boolean,
  ): Promise<void> {
    if (part.hydrated) return;
    if (ep.load) {
      // Loader runs on first access of any kind (read or write) — seed then apply.
      if (!part.hydrating) {
        const load = ep.load;
        part.hydrating = (async () => {
          const loaded = await load(fakeReq, ctx);
          fillPartition(ep, part, loaded);
          part.hydrated = true;
        })().finally(() => { part.hydrating = null; });
      }
      await part.hydrating;
      return;
    }
    // Static seed: each partition gets its own deep clone.
    fillPartition(ep, part, structuredClone(ep.seed));
    part.hydrated = true;
    void isRead;
  }

  /** CRUD against a single partition's handle. `itemId` set ⇒ item op; else collection op. */
  function crudOnPartition(
    part: DataPartition,
    ep: InternalEndpoint,
    method: string,
    itemId: string | null,
    body: unknown,
  ): HandlerResult | null {
    const list = part.listHandle;
    const rec = part.recordHandle;
    if (list) {
      if (method === 'GET' && itemId === null) return { status: 200, body: list.data };
      if (method === 'GET' && itemId !== null) {
        const item = list.findById(itemId);
        return item ? { status: 200, body: item } : { status: 404, body: { error: 'Not found' } };
      }
      if (method === 'POST' && itemId === null) {
        const item = (body || {}) as Record<string, unknown>;
        if (!(ep.idKey in item) || item[ep.idKey] == null) item[ep.idKey] = list.nextId();
        return { status: 201, body: list.insert(item) };
      }
      if ((method === 'PUT' || method === 'PATCH') && itemId !== null) {
        if (!list.findById(itemId)) return { status: 404, body: { error: 'Not found' } };
        return { status: 200, body: list.update(itemId, (body || {}) as Record<string, unknown>) };
      }
      if (method === 'DELETE' && itemId !== null) {
        return list.remove(itemId) ? { status: 200, body: { deleted: true } } : { status: 404, body: { error: 'Not found' } };
      }
      return null;
    }
    if (rec) {
      if (itemId !== null) return null; // record endpoints have no item sub-paths
      if (method === 'GET') return { status: 200, body: rec.data };
      if (method === 'PATCH' && body && typeof body === 'object') { rec.set(body as Partial<object>); return { status: 200, body: rec.data }; }
      if (method === 'PUT' && body && typeof body === 'object') { rec.replace(body as object); return { status: 200, body: rec.data }; }
      if (method === 'DELETE') { rec.replace({}); return { status: 200, body: { deleted: true } }; }
    }
    return null;
  }

  // Schema validation
  function runSchema(schema: ParseableSchema, data: unknown): { ok: true; data: unknown } | { ok: false; result: HandlerResult } {
    const result = schema.safeParse(data);
    if (result.success) return { ok: true, data: result.data };
    return { ok: false, result: { status: 400, body: { error: 'Validation failed', details: result.error.issues ?? result.error.message } } };
  }

  function validateSchemas(schemas: InternalEndpoint['schemas'], req: MockrRequest): HandlerResult | null {
    if (!schemas) return null;
    if (schemas.body) { const r = runSchema(schemas.body, req.body); if (!r.ok) return r.result; (req as any).body = r.data; }
    if (schemas.query) { const r = runSchema(schemas.query, req.query); if (!r.ok) return r.result; (req as any).query = r.data; }
    if (schemas.params) { const r = runSchema(schemas.params, req.params); if (!r.ok) return r.result; (req as any).params = r.data; }
    return null;
  }

  // Proxy
  async function handleProxy(method: string, url: string, headers: Record<string, string | string[] | undefined>, body: unknown): Promise<Exclude<HandlerResult, FileResult> | null> {
    if (!proxyTarget) return null;
    const targetUrl = proxyTarget + url;
    const fetchHeaders: Record<string, string> = {};
    // Body shape: Buffer = forward as-is (preserve exact bytes); string = forward as-is;
    // anything else (object/null/undefined) = legacy path, JSON-stringify.
    const isBuffer = Buffer.isBuffer(body);
    const isString = typeof body === 'string';
    // Drop hop-by-hop headers and proxy-internal trace headers (forwarded, via,
    // x-forwarded-for, x-real-ip) so upstream access logs don't see the hop.
    // KEEP x-forwarded-host / x-forwarded-proto / x-forwarded-port — Django
    // (USE_X_FORWARDED_HOST), Rails, etc. read these to build redirect_uri /
    // absolute URLs pointing back at the original client (browser on
    // localhost:3000), which is required for OAuth / SSO callbacks to come
    // back through the dev proxy chain instead of going direct to upstream.
    // Origin/Referer are rewritten below — must drop incoming localhost values
    // first or CSRF/origin checks reject the request.
    const stripReq = new Set([
      'host',
      'connection',
      'keep-alive',
      'transfer-encoding',
      'content-length',
      'te',
      'trailer',
      'upgrade',
      'proxy-authenticate',
      'proxy-authorization',
      'forwarded',
      'via',
      'x-forwarded-for',
      'x-forwarded-server',
      'x-real-ip',
      'origin',
      'referer',
    ]);
    for (const [k, v] of Object.entries(headers)) {
      if (v && !stripReq.has(k.toLowerCase())) fetchHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    // Edge mode: nothing in front of mockr sets the forwarded headers, so it
    // declares them itself from the request the browser actually made. Without
    // this the upstream sees only its own hostname and builds SSO redirect_uri
    // / absolute Location pointing at itself, dropping the browser out of the
    // mock host (and its session) mid-login.
    if (proxyEdge) {
      const incomingHost = headers['host'];
      const hostValue = Array.isArray(incomingHost) ? incomingHost[0] : incomingHost;
      if (!headers['x-forwarded-host'] && hostValue) headers = { ...headers, 'x-forwarded-host': hostValue };
      if (!headers['x-forwarded-proto']) headers = { ...headers, 'x-forwarded-proto': 'http' };
      for (const k of ['x-forwarded-host', 'x-forwarded-proto'] as const) {
        const v = headers[k];
        if (typeof v === 'string') fetchHeaders[k] = v;
      }
    }
    // Rewrite Origin + Referer so server-side CSRF checks pass.
    // When upstream uses USE_X_FORWARDED_HOST (Django) / TrustProxy (Rails)
    // it computes get_host() from X-Forwarded-Host, and CSRF expects Origin
    // to match THAT host — not the proxy target. So if X-Forwarded-Host is
    // present (devServer added it), align Origin/Referer with the forwarded
    // host. Otherwise fall back to upstream target — matches plain Host.
    // Host = X-Forwarded-Host when present (browser's host), else upstream.
    // Scheme = upstream's scheme — Django/Rails behind nginx-uwsgi terminate
    // TLS at the edge and force is_secure()=https via SECURE_PROXY_SSL_HEADER,
    // so CSRF expects origin scheme to match upstream's, not the dev http.
    const xfHostRaw = headers['x-forwarded-host'];
    const xfHost = Array.isArray(xfHostRaw) ? xfHostRaw[0] : xfHostRaw;
    const target = new URL(proxyTarget);
    const originHost = (typeof xfHost === 'string' && xfHost) || target.host;
    fetchHeaders['origin'] = `${target.protocol}//${originHost}`;
    fetchHeaders['referer'] = `${target.protocol}//${originHost}${url}`;
    // Standalone-tool escape hatch: inject configured upstream headers
    // (e.g. an auth Cookie) FILL-IF-ABSENT — only when the request didn't
    // already carry that header (case-insensitive). The real browser flow
    // always sends Cookie, so a live session is never clobbered. See CONTEXT.md.
    if (proxyHeaders) {
      const present = new Set(Object.keys(fetchHeaders).map((k) => k.toLowerCase()));
      for (const [k, v] of Object.entries(proxyHeaders)) {
        if (!present.has(k.toLowerCase())) fetchHeaders[k] = v;
      }
    }
    const fetchOpts: RequestInit = { method, headers: fetchHeaders, redirect: 'manual' };
    if (method !== 'GET' && method !== 'HEAD') {
      if (isBuffer) {
        if ((body as Buffer).length > 0) fetchOpts.body = new Uint8Array(body as Buffer);
      } else if (isString) {
        if ((body as string).length > 0) fetchOpts.body = body as string;
      } else if (body !== undefined && body !== null) {
        fetchOpts.body = JSON.stringify(body);
        if (!Object.keys(fetchHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          fetchHeaders['content-type'] = 'application/json';
        }
      }
    }

    const res = await fetch(targetUrl, fetchOpts);
    const resHeaders: Record<string, string | string[]> = {};
    const skipHeaders = new Set(['content-length', 'transfer-encoding', 'content-encoding', 'set-cookie']);
    res.headers.forEach((val, key) => { if (!skipHeaders.has(key.toLowerCase())) resHeaders[key] = val; });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    if (setCookies.length) {
      // Strip Domain so a cookie scoped to the upstream host still sticks on
      // the host the browser is on. Secure also goes on the dev-proxy path
      // (localhost over HTTP would drop it), but is kept in edge mode: the
      // hosted mock server is served over TLS, and SameSite=None needs it.
      resHeaders['set-cookie'] = setCookies.map((c) => {
        const noDomain = c.replace(/;\s*Domain=[^;]+/i, '');
        return proxyEdge ? noDomain : noDomain.replace(/;\s*Secure/i, '');
      });
    }

    if (res.status >= 300 && res.status < 400) {
      // Rewrite same-origin absolute Location to relative so browser stays in
      // the proxy chain (else cookies set on localhost are lost when the
      // browser navigates directly to upstream — breaks OAuth/SSO flows).
      // External Location (e.g. auth0) is left untouched.
      const loc = resHeaders['location'];
      if (typeof loc === 'string') {
        try {
          const u = new URL(loc);
          const t = new URL(proxyTarget);
          if (u.origin.toLowerCase() === t.origin.toLowerCase()) {
            resHeaders['location'] = u.pathname + u.search + u.hash;
          }
        } catch {
          // Relative Location — already same-origin from browser's POV. No-op.
        }
      }
      return { status: res.status, body: '', headers: resHeaders };
    }

    const resBody = await res.text();
    const ctRaw = resHeaders['content-type'];
    const contentType = (typeof ctRaw === 'string' ? ctRaw : '').toLowerCase();
    const isJson = contentType.includes('application/json') || contentType.includes('+json');
    if (!isJson) return { raw: true, status: res.status, body: resBody, headers: resHeaders };
    let parsedBody: unknown;
    try { parsedBody = JSON.parse(resBody); } catch { parsedBody = resBody; }
    return { status: res.status, body: parsedBody, headers: resHeaders };
  }

  // Bridges per-request context from handleRequest to the top-level catch
  // (which only has `req` in scope) so a thrown 500 can name the request and
  // the last forward.
  interface RequestErrorContext {
    method: string;
    path: string;
    fullUrl: string;
    lastForward: { path: string; status: number } | null;
  }
  const requestErrorContext = new WeakMap<IncomingMessage, RequestErrorContext>();

  // Request handler
  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const start = performance.now();
    const method = (req.method || 'GET').toUpperCase();
    const fullUrl = req.url || '/';
    const path = getPath(fullUrl);
    const query = parseQuery(fullUrl);
    const rawBody = await readBody(req);
    const reqHeaders: Record<string, string | string[] | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) reqHeaders[k] = v;
    const reqContentType = typeof reqHeaders['content-type'] === 'string' ? (reqHeaders['content-type'] as string) : undefined;
    const body = parseBody(rawBody, reqContentType);

    // Request log draft — control routes are never logged (the inspector must
    // not show its own polling). Sealed on response finish so short-circuited
    // requests (fault, middleware, proxy) land in the log too.
    const logDraft: RequestLogDraft | null =
      path === '/__mockr' || path.startsWith('/__mockr/')
        ? null
        : requestLog.begin({ method, path, query: getQueryString(fullUrl), requestBody: body });
    if (logDraft) res.on('finish', () => requestLog.finish(logDraft, res.statusCode));

    // Whether the request selected a scenario itself. Captured before the
    // global pin injects one, because both pins are defaults that only apply
    // when the request named nothing.
    const requestNamedScenario =
      reqHeaders['x-mockr-scenario'] !== undefined || query._scenario !== undefined;

    // A pinned request-scenario acts as a default, never an override: it is
    // applied only when the request names no scenario itself, so an explicit
    // `x-mockr-scenario` header or `?_scenario=` still wins.
    if (pinnedRequestScenario !== null && !requestNamedScenario) {
      reqHeaders['x-mockr-scenario'] = pinnedRequestScenario;
    }

    // Resolve the scenario selector once, here, so every handler reads it off
    // `req.scenario` instead of re-parsing headers and query itself.
    const selectedScenario = reqHeaders['x-mockr-scenario'] ?? query._scenario;

    const fakeReq: MockrRequest = {
      method, path, params: {}, query, headers: reqHeaders, body,
      ...(typeof selectedScenario === 'string' ? { scenario: selectedScenario } : {}),
    };

    /**
     * Point `req.scenario` at the pin held for the endpoint about to run. The
     * site pin outranks the global one and is skipped entirely when the
     * request named a scenario itself. See ADR-0003.
     */
    const applySitePin = (ep: InternalEndpoint, verb: string) => {
      if (requestNamedScenario || typeof ep.url !== 'string') return;
      const pinned = scenarioPins.get(ep.url, verb);
      if (pinned !== undefined) fakeReq.scenario = pinned;
    };

    // Per-request ctx — augments shared `handlerContext` with `forward` that
    // captures the current request and dispatches to the configured proxy.
    let forwardUsed = false;
    // Per-request context the top-level error handler reads to enrich a thrown
    // 500: which request failed, and the last ctx.forward() result (a non-2xx
    // forward is the usual reason a handler then crashes reading the body).
    const errCtx: RequestErrorContext = { method, path, fullUrl, lastForward: null };
    requestErrorContext.set(req, errCtx);
    const ctx: HandlerContext = {
      endpoint: ((url: string) =>
        resolveEndpointHandle(url, fakeReq.params as Record<string, string>, ctx)) as HandlerContext['endpoint'],
      forward: (async (patch?: import('./types.js').ForwardPatch) => {
        if (!proxyTarget) {
          throw new Error('ctx.forward() requires proxy.target in mockr config');
        }
        forwardUsed = true;
        const fwdMethod = (patch?.method ?? method).toUpperCase();
        const fwdPath = patch?.path ?? fullUrl;
        const baseHeaders = patch?.headers ?? reqHeaders;
        // Drop hop-by-hop / body-derived headers — when method or body changes
        // they no longer match. fetch will recompute as needed.
        const fwdHeaders: Record<string, string | string[] | undefined> = {};
        for (const [k, v] of Object.entries(baseHeaders)) {
          const lk = k.toLowerCase();
          if (lk === 'content-length' || lk === 'transfer-encoding' || lk === 'connection') continue;
          fwdHeaders[k] = v;
        }
        const fwdBody = patch && 'body' in patch ? patch.body : rawBody;

        // Mem-session lookup BEFORE fetch — replay returns cached upstream
        // response so handler mutation runs fresh on a clone (cache stays clean).
        const cacheKey = { method: fwdMethod, path: getPath(fwdPath), query: parseQuery(fwdPath) };
        const cached = memorySessions.lookupResponse(cacheKey);
        if (cached) {
          errCtx.lastForward = { path: cacheKey.path, status: cached.status };
          return {
            status: cached.status,
            body: structuredClone(cached.body),
            headers: { ...cached.headers },
          } as { status: number; body: unknown; headers: Record<string, string | string[]> };
        }

        let result: HandlerResult | null;
        try {
          result = await handleProxy(fwdMethod, fwdPath, fwdHeaders, fwdBody);
        } catch (e) {
          // fetch() rejects (ECONNREFUSED, DNS, TLS) before we ever see a status.
          // Raw "fetch failed" is useless — name the call, the target, and the cause.
          const cause = e instanceof Error ? e.message : String(e);
          throw new Error(`ctx.forward() could not reach proxy target ${proxyTarget}${cacheKey.path}: ${cause}`, { cause: e });
        }
        if (!result) throw new Error(`ctx.forward() proxy target unreachable: ${proxyTarget}`);
        errCtx.lastForward = { path: cacheKey.path, status: result.status ?? 200 };

        // Record AFTER fetch — snapshot upstream pre-mutation. Handler will
        // mutate `result.body` next; we deep-copy so the cached entry is
        // immune to that mutation.
        const ctHeader = result.headers && (result.headers as Record<string, unknown>)['content-type'];
        const contentType = (typeof ctHeader === 'string' ? ctHeader : '') || 'application/json';
        const bodyText = typeof result.body === 'string' ? result.body : JSON.stringify(result.body);
        memorySessions.recordResponse(cacheKey, {
          status: result.status || 200,
          headers: result.headers || {},
          body: typeof result.body === 'object' && result.body !== null ? structuredClone(result.body) : result.body,
          bodyText,
          contentType,
        });

        return result as { status: number; body: unknown; headers: Record<string, string | string[]> };
      }) as HandlerContext['forward'],
      error: (status: number, message?: string) => ({
        status,
        body: message === undefined ? undefined : { error: message },
      }),
      created: (body: unknown) => ({ status: 201, body }),
      noContent: () => ({ status: 204, body: undefined }),
      file: (path: string, opts?: { status?: number; headers?: Record<string, string | string[]> }) =>
        ({ file: true as const, path, status: opts?.status, headers: opts?.headers }),
    };

    // Runtime control surface: delay, fault injection, request log (+ SSE),
    // reset, proxy target, and direct store read/write. Serves
    // `GET /__mockr/target` too, so external tooling (dev-server probes,
    // browser extensions) still discovers the live target without parsing the
    // user's config.
    if (
      handleRuntimeControl(path, method, body, req, res, {
        endpoints,
        recordHandles,
        requestLog,
        getGlobalDelay: () => runtimeGlobalDelay,
        setGlobalDelay: (value) => { runtimeGlobalDelay = value; },
        getGlobalFault: () => runtimeGlobalFault,
        setGlobalFault: (value) => { runtimeGlobalFault = value; },
        getProxyTarget: () => proxyTarget,
        setProxyTarget: (nameOrUrl) => {
          if (nameOrUrl === null) { proxyTarget = null; proxyEnabled = false; return; }
          proxyTarget = proxyTargets && nameOrUrl in proxyTargets ? proxyTargets[nameOrUrl] : nameOrUrl;
          proxyEnabled = true;
        },
        getProxyTargets: () => proxyTargets,
        isProxyEnabled: () => proxyEnabled,
        reset: resetAll,
      })
    ) {
      return;
    }

    // Scenario switching
    if (path === '/__mockr/scenario' && method === 'POST') {
      const reqBody = body as { name?: string } | undefined;
      if (reqBody?.name && scenarios[reqBody.name]) {
        applyScenario(reqBody.name);
        return sendJson(res, 200, { scenario: reqBody.name });
      }
      return sendJson(res, 400, { error: 'Unknown scenario' });
    }

    // Per-request scenario pinning. With `url` it pins that endpoint alone
    // (many such pins coexist); without one it sets the global fallback.
    // `name: null` clears whichever pin was addressed. Unlike a config-level
    // scenario switch this touches no endpoint state. See ADR-0003.
    if (path === '/__mockr/request-scenario' && method === 'POST') {
      const reqBody = body as { url?: string; method?: string; name?: string | null } | undefined;
      const name = reqBody?.name ?? null;

      if (typeof reqBody?.url === 'string') {
        const resolved = resolveSite(scenarioSites, { url: reqBody.url, method: reqBody.method });
        if (!resolved.site) {
          return sendJson(res, 400, { error: resolved.error });
        }
        const site = resolved.site;
        if (name === null) {
          scenarioPins.clear(site.url, site.method);
          return sendJson(res, 200, { url: site.url, method: site.method, requestScenario: null });
        }
        if (!site.names.includes(name)) {
          return sendJson(res, 400, {
            error: `Unknown scenario '${name}' for ${site.method} '${site.url}'. Declared: ${site.names.join(', ')}`,
          });
        }
        scenarioPins.set(site.url, site.method, name);
        return sendJson(res, 200, { url: site.url, method: site.method, requestScenario: name });
      }

      if (name !== null && !requestScenarioNames.includes(name)) {
        return sendJson(res, 400, {
          error: `Unknown request scenario '${name}'. Declared: ${requestScenarioNames.join(', ') || '(none)'}`,
        });
      }
      pinnedRequestScenario = name;
      return sendJson(res, 200, { requestScenario: name });
    }

    // Clears every pin at once — each endpoint's and the global fallback.
    if (path === '/__mockr/request-scenario' && method === 'DELETE') {
      scenarioPins.clearAll();
      pinnedRequestScenario = null;
      return sendJson(res, 200, { requestScenario: null, endpoints: [] });
    }

    // Machine-readable scenario state, so tests and scripts skip the HTML.
    if (path === '/__mockr/state' && method === 'GET') {
      return sendJson(res, 200, {
        // Config scenario names, so the panel can render the switcher without a
        // second source of truth for what the config declares.
        scenarios: Object.keys(scenarios),
        activeScenario: activeScenarioName,
        requestScenario: {
          global: pinnedRequestScenario,
          endpoints: siteStates(scenarioSites, scenarioPins),
        },
      });
    }

    // Control routes (/__mockr/*) — also catch the bare /__mockr landing path.
    if (path === '/__mockr' || path.startsWith('/__mockr/')) {
      const handled = await handleControlRoute(path, method, body, res, {
        recorder, endpoints, mocksDir, serverFile, scenarios: scenarios as Record<string, unknown>,
        activeScenario: activeScenarioName, memorySessions, recordHandles,
        requestScenarios: requestScenarioNames, pinnedRequestScenario,
        scenarioSites: siteStates(scenarioSites, scenarioPins),
      });
      if (handled) return;
    }

    // Pre-scan for route-level delay so we can:
    //   (a) skip any global `delay`-named middleware (route wins, never additive)
    //   (b) apply the delay AFTER global pre middleware but BEFORE dispatch
    // Matches the same logic the dispatch loop uses (URL/method/methods-verb
    // gating). Only enabled, non-WS endpoints participate — disabled endpoints
    // fall through to proxy with no artificial wait per ADR-0001.
    let matchedDelay: import('./types.js').EndpointDelay | undefined;
    let matchedFault: import('./types.js').FaultConfig | undefined;
    let matchedEndpointUrl: string | null = null;
    for (const ep of endpoints) {
      if (ep.disabled) continue;
      if (ep.wsRuntime) continue;
      if (matchedDelay !== undefined && matchedFault !== undefined) break;
      if (ep.delay === undefined && ep.fault === undefined && matchedEndpointUrl !== null) continue;
      const routeMatch = ep.matcher(path);
      const epUrlStr = typeof ep.url === 'string' ? ep.url : null;
      const urlMatches =
        routeMatch !== null ||
        (epUrlStr !== null && (path === epUrlStr || path.startsWith(epUrlStr + '/')));
      if (!urlMatches) continue;
      if (ep.methods) {
        if (!ep.methods[method] && !ep.isData) continue;
      } else if (ep.method && ep.method.toUpperCase() !== method) {
        continue;
      }
      // First matching endpoint names the route in the request log; delay and
      // fault are each taken from the first match that declares one.
      matchedEndpointUrl ??= epUrlStr ?? (typeof ep.url === 'string' ? ep.url : ep.url.source);
      if (matchedDelay === undefined && ep.delay !== undefined) matchedDelay = ep.delay;
      if (matchedFault === undefined && ep.fault !== undefined) matchedFault = ep.fault;
    }
    if (logDraft) logDraft.endpoint = matchedEndpointUrl;

    // A runtime global delay fills in wherever no route-level delay matched —
    // including proxied and 404 requests, matching the `delay()` middleware it
    // stands in for.
    if (matchedDelay === undefined && runtimeGlobalDelay !== undefined) {
      matchedDelay = runtimeGlobalDelay;
    }

    // Pre-middleware (skip global `delay`-named middleware when route-level
    // delay applies — per-route wins, never additive)
    for (const mw of middlewares) {
      if (mw.pre) {
        if (matchedDelay !== undefined && mw.name === 'delay') continue;
        const result = await mw.pre(fakeReq);
        if (result && 'body' in result) return sendJson(res, result.status || 200, result.body, result.headers);
      }
    }

    // Apply route-level delay
    let appliedDelayMs: number | null = null;
    if (matchedDelay !== undefined) {
      const ms = typeof matchedDelay === 'number'
        ? matchedDelay
        : matchedDelay.min + Math.random() * (matchedDelay.max - matchedDelay.min);
      const rounded = Math.round(ms);
      if (rounded > 0) await new Promise((r) => setTimeout(r, rounded));
      appliedDelayMs = rounded;
    }

    if (logDraft) logDraft.delayMs = appliedDelayMs;

    // Fault injection fires after the delay (slow, then broken) and before any
    // dispatch. A per-endpoint fault wins over the global one, never additive.
    const activeFault = matchedFault ?? runtimeGlobalFault ?? null;
    if (activeFault && activeFault.rate > 0 && Math.random() < activeFault.rate) {
      const faultStatus = activeFault.status ?? 500;
      const faultBody = activeFault.body ?? { error: 'Injected fault' };
      if (logDraft) { logDraft.source = 'fault'; logDraft.responseBody = faultBody; }
      console.log(`  fault ${method.padEnd(6)} ${faultStatus} ${fullUrl}`);
      return sendJson(res, faultStatus, faultBody, {
        'X-Mockr-Fault': 'injected',
        ...(appliedDelayMs !== null ? { 'X-Mockr-Delay': String(appliedDelayMs) } : {}),
      });
    }

    let handlerResult: HandlerResult | null = null;
    let source: 'mock' | 'proxy' | '404' | 'fwd' = '404';

    // 1. Try endpoints (first match wins)
    for (const ep of endpoints) {
      if (ep.disabled) continue;

      // Methods-map dispatch — overlays default behavior. When the request's
      // verb is in `ep.methods`, run that handler. When the verb is missing
      // AND the endpoint has no data fallback, respond 405 with `Allow`.
      if (ep.methods) {
        const routeMatch = ep.matcher(path);
        const epUrlStr = typeof ep.url === 'string' ? ep.url : null;
        const urlMatches =
          routeMatch !== null ||
          (epUrlStr !== null && (path === epUrlStr || path.startsWith(epUrlStr + '/')));
        if (urlMatches) {
          const spec = ep.methods[method];
          if (spec) {
            fakeReq.params = (routeMatch?.params ?? {}) as Record<string, string>;
            const validationError = validateSchemas(
              { body: spec.body, query: spec.query, params: spec.params },
              fakeReq,
            );
            if (validationError) { handlerResult = validationError; source = 'mock'; break; }
            applySitePin(ep, method);
            handlerResult = await spec.fn(fakeReq, ctx);
            source = 'mock';
            break;
          }
          // Verb not in methods map. If endpoint has no data fallback, 405.
          if (!ep.isData) {
            const allowed = Object.keys(ep.methods).join(', ');
            res.statusCode = 405;
            res.setHeader('Allow', allowed);
            res.end();
            return;
          }
          // Else: fall through to default CRUD dispatch below.
        }
      }

      if (ep.isData) {
        if (ep.activeHandler) {
          const routeMatch = ep.matcher(path);
          if (routeMatch) {
            fakeReq.params = routeMatch.params as Record<string, string>;
            handlerResult = await ep.activeHandler(fakeReq, ctx);
            source = 'mock';
            break;
          }
        }
        // ADR-0002: partitioned data endpoint — match via matcher, route to the
        // store partition for the resolved param-set.
        if (ep.partitions) {
          let params: Record<string, string> | null = null;
          let itemId: string | null = null;
          const coll = ep.matcher(path);
          if (coll) {
            params = coll.params as Record<string, string>;
          } else if (ep.itemMatcher) {
            const im = ep.itemMatcher(path);
            if (im) {
              const p = { ...(im.params as Record<string, string>) };
              itemId = p.__item ?? null;
              delete p.__item;
              params = p;
            }
          }
          if (!params) continue;
          if (ep.method && ep.method.toUpperCase() !== method) continue;
          fakeReq.params = params;
          const part = getOrCreatePartition(ep, partitionKey(params));
          await ensurePartitionSeeded(ep, part, fakeReq, ctx, method === 'GET' || method === 'HEAD');
          handlerResult = crudOnPartition(part, ep, method, itemId, body);
          if (handlerResult) { source = 'mock'; break; }
          continue;
        }
        const epUrl = typeof ep.url === 'string' ? ep.url : null;
        if (epUrl) {
          if (path === epUrl || path.startsWith(epUrl + '/')) {
            if (ep.method && ep.method.toUpperCase() !== method) continue;
            if (ep.load && !ep.hydrated) {
              // Read triggers the loader; a write before any read latches
              // ownership without loading (the write owns the store as-is).
              if (method === 'GET' || method === 'HEAD') {
                // In-flight guard: concurrent first reads share one promise so
                // the loader (and its forward) runs exactly once.
                if (!ep.hydrating) {
                  const load = ep.load;
                  ep.hydrating = (async () => {
                    const loaded = await load(fakeReq, ctx);
                    if (ep.listHandle) {
                      ep.listHandle.data = loaded as Record<string, unknown>[];
                    } else {
                      const rec = recordHandles.get(ep);
                      if (rec) rec.replace(loaded as object);
                    }
                    ep.hydrated = true;
                  })().finally(() => { ep.hydrating = null; });
                }
                await ep.hydrating;
              } else {
                ep.hydrated = true;
              }
            }
            if (ep.listHandle) {
              handlerResult = handleListCrud(ep, method, path, body);
            } else if (recordHandles.has(ep)) {
              handlerResult = handleRecordCrud(ep, method, path, body);
            }
            if (handlerResult) { source = 'mock'; break; }
          }
        }
        continue;
      }

      const routeMatch = ep.matcher(path);
      if (!routeMatch) continue;
      if (ep.method && ep.method.toUpperCase() !== method) continue;

      if (ep.isHandler) {
        const handlerFn = ep.activeHandler;
        if (handlerFn) {
          fakeReq.params = routeMatch.params as Record<string, string>;
          const validationError = validateSchemas(ep.schemas, fakeReq);
          if (validationError) { handlerResult = validationError; source = 'mock'; break; }
          applySitePin(ep, ep.method ?? method);
          handlerResult = await handlerFn(fakeReq, ctx);
          source = 'mock';
          break;
        }
      }

      if (ep.isStatic) {
        if (method === 'GET') {
          handlerResult = { status: ep.staticResponse.status, body: ep.staticResponse.body, headers: ep.staticResponse.headers };
        } else if (method === 'PATCH' && typeof ep.staticBody === 'object' && ep.staticBody !== null) {
          const patched = { ...(ep.staticBody as Record<string, unknown>), ...(body as Record<string, unknown>) };
          ep.staticBody = patched;
          ep.staticResponse = { ...ep.staticResponse, body: patched };
          handlerResult = { status: 200, body: patched };
        } else if (method === 'PUT') {
          ep.staticBody = body;
          ep.staticResponse = { ...ep.staticResponse, body };
          handlerResult = { status: 200, body };
        } else if (method === 'DELETE') {
          ep.staticBody = {};
          ep.staticResponse = { ...ep.staticResponse, body: {} };
          handlerResult = { status: 200, body: { deleted: true } };
        } else {
          handlerResult = { status: ep.staticResponse.status, body: ep.staticResponse.body, headers: ep.staticResponse.headers };
        }
        source = 'mock';
        break;
      }
    }

    // 2. Try memory-session replay (cache hit serves instantly)
    let cachedHit: ReturnType<typeof memorySessions.lookupResponse> = undefined;
    if (!handlerResult) {
      cachedHit = memorySessions.lookupResponse({ method, path, query });
      if (cachedHit) {
        handlerResult = { status: cachedHit.status, body: cachedHit.body, headers: cachedHit.headers };
        source = 'mock';
      }
    }

    // 3. Try proxy
    if (!handlerResult && config.proxy && proxyEnabled) {
      try {
        handlerResult = await handleProxy(method, fullUrl, reqHeaders, rawBody);
      } catch (e) {
        // fetch() rejects (ECONNREFUSED, DNS, TLS) before a status exists.
        // Name the proxy target + cause instead of a bare "fetch failed".
        const cause = e instanceof Error ? e.message : String(e);
        throw new Error(`proxy could not reach ${proxyTarget}${fullUrl}: ${cause}`, { cause: e });
      }
      if (handlerResult) {
        source = 'proxy';
        const ctHeader = handlerResult.headers && handlerResult.headers['content-type'];
        const contentType = (typeof ctHeader === 'string' ? ctHeader : '') || 'application/json';
        // Pre-serialize once at record time — replay hits skip JSON.stringify entirely.
        const bodyText =
          typeof handlerResult.body === 'string'
            ? handlerResult.body
            : JSON.stringify(handlerResult.body);
        memorySessions.recordResponse(
          { method, path, query },
          {
            status: handlerResult.status || 200,
            headers: handlerResult.headers || {},
            body: handlerResult.body,
            bodyText,
            contentType,
          },
        );
      }
    }

    // 4. 404
    if (!handlerResult) handlerResult = { status: 404, body: { error: 'Not found' } };

    // Post-middleware
    for (const mw of middlewares) {
      if (mw.post) {
        const result = await mw.post(fakeReq, handlerResult);
        if (result && 'body' in result) handlerResult = result;
      }
    }

    // Contract-drift verify: check the outgoing body against the endpoint's
    // responseSchema and report mismatches. Skips raw responses.
    if (config.verify && !('raw' in handlerResult && handlerResult.raw) && !('file' in handlerResult)) {
      for (const chk of verifyChecks) {
        if (chk.method !== method || !chk.matcher(path)) continue;
        const parsed = chk.schema.safeParse(handlerResult.body);
        if (!parsed.success) {
          console.warn(`  drift  ${method.padEnd(6)} ${fullUrl} — response failed responseSchema`);
          config.onDrift?.({ url: chk.url, method, issues: parsed.error.issues ?? parsed.error.message });
        }
        break;
      }
    }

    const status = handlerResult.status || 200;
    const ms = (performance.now() - start).toFixed(0);
    if (source === 'mock' && forwardUsed) source = 'fwd';
    if (logDraft) {
      logDraft.source = source;
      logDraft.responseBody = 'file' in handlerResult ? { file: handlerResult.path } : handlerResult.body;
    }
    const tag = source === 'mock' ? 'mock' : source === 'proxy' ? '  ->' : source === 'fwd' ? ' fwd' : ' 404';
    console.log(`  ${tag}  ${method.padEnd(6)} ${status} ${fullUrl} ${ms}ms`);

    // Stamp `X-Mockr-Delay` on every response that fired a route-level delay
    // (including delay: 0 — informative for "is it me, or mockr?" debugging).
    if (appliedDelayMs !== null) {
      const existing = handlerResult.headers || {};
      handlerResult = { ...handlerResult, headers: { ...existing, 'X-Mockr-Delay': String(appliedDelayMs) } } as HandlerResult;
    }

    if ('file' in handlerResult) {
      await sendFile(req, res, handlerResult, status);
    } else if ('raw' in handlerResult && handlerResult.raw) {
      sendRaw(res, status, handlerResult.body as string | Buffer, handlerResult.headers);
    } else if (cachedHit && cachedHit.bodyText !== undefined) {
      // Fast path: serve the pre-serialized cached body, no re-stringify.
      const headers: Record<string, string | string[]> = {
        'Content-Type': cachedHit.contentType || 'application/json',
        ...cachedHit.headers,
        ...(appliedDelayMs !== null ? { 'X-Mockr-Delay': String(appliedDelayMs) } : {}),
      };
      sendRaw(res, status, cachedHit.bodyText, headers);
    } else {
      sendJson(res, status, handlerResult.body, handlerResult.headers);
    }
  }

  // Start server
  const server = createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      const ectx = requestErrorContext.get(req);
      const errorBody: Record<string, unknown> = ectx
        ? { error: `Handler for ${ectx.method} ${ectx.path} threw: ${message}`, method: ectx.method, path: ectx.path }
        : { error: message };
      if (ectx?.lastForward) {
        const fwd = ectx.lastForward;
        errorBody.forward = { path: fwd.path, status: fwd.status };
        if (fwd.status < 200 || fwd.status >= 300) {
          // Most common cause of a handler crash: it read a field off a body
          // shape that only exists on a 2xx response.
          errorBody.hint = `ctx.forward() to ${fwd.path} returned ${fwd.status} (non-2xx). The handler likely read a field that only exists on a successful response body — guard on the forwarded status before using the body.`;
        }
      }
      if (stack) errorBody.stack = stack;
      console.error(`[mockr] Error handling ${req.method} ${req.url}:`, err);
      sendJson(res, 500, errorBody);
    }
  });

  // WebSocket upgrade handling. Match the request path against any registered
  // ws endpoint; on hit, hand off to its runtime. On miss, close the socket —
  // proxy passthrough for ws upgrades is a separate phase.
  server.on('upgrade', (req, sock, head) => {
    const url = req.url || '/';
    const path = getPath(url);
    for (const ep of endpoints) {
      if (!ep.wsRuntime) continue;
      const m = ep.matcher(path);
      if (!m) continue;
      const start = performance.now();
      const epUrlStr = typeof ep.url === 'string' ? ep.url : ep.url.source;
      console.log(`  ws    OPEN          ${epUrlStr} 0ms`);
      ep.wsRuntime.handleUpgrade(req, sock, head, m.params);
      void start;
      return;
    }
    // No mock matched — refuse the upgrade. (Proxy passthrough TBD.)
    sock.write('HTTP/1.1 404 Not Found\r\n\r\n');
    sock.destroy();
  });

  return new Promise<MockrServer<TEndpoints>>((resolvePromise, reject) => {
    server.listen(config.port ?? 0, () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') { reject(new Error('Failed to get server address')); return; }
      const port = addr.port;
      const url = `http://localhost:${port}`;

      const mockrServer = {
        url,
        port,
        endpoint(urlKey: string) { return getEndpointHandle(urlKey); },
        use(middleware: Middleware) { middlewares.push(middleware); },
        async scenario(name: string) { applyScenario(name); },
        async reset() {
          resetAll();
        },
        async save(savePath: string) {
          const snapshot: Record<string, unknown> = {};
          for (const ep of endpoints) {
            const key = typeof ep.url === 'string' ? ep.url : ep.url.source;
            if (ep.listHandle) snapshot[key] = ep.listHandle.data;
            else {
              const rec = recordHandles.get(ep);
              if (rec) snapshot[key] = rec.data;
              else if (ep.isStatic) snapshot[key] = ep.staticBody;
            }
          }
          await writeFile(resolve(savePath), JSON.stringify(snapshot, null, 2), 'utf-8');
        },
        async close() {
          dataFileWatcher.closeAll();
          if (wsRuntimes.size > 0) {
            closeAllClients(wsRuntimes, 1001, 'going away');
            for (const r of wsRuntimes) r.wss.close();
          }
          return new Promise<void>((res, rej) => { server.close((err) => (err ? rej(err) : res())); });
        },
        async setPort(newPort: number) {
          await new Promise<void>((res, rej) => { server.close((err) => (err ? rej(err) : res())); });
          await new Promise<void>((res, rej) => {
            server.listen(newPort, () => {
              const addr = server.address();
              if (!addr || typeof addr === 'string') { rej(new Error('Failed to get server address')); return; }
              (mockrServer as any).url = `http://localhost:${addr.port}`;
              (mockrServer as any).port = addr.port;
              res();
            });
            server.once('error', rej);
          });
        },

        // Endpoint control
        listEndpoints() {
          return endpoints.map((ep) => {
            const epUrl = typeof ep.url === 'string' ? ep.url : ep.url.source;
            const type = ep.isData ? 'data' as const : ep.isHandler ? 'handler' as const : 'static' as const;
            const itemCount = ep.listHandle ? ep.listHandle.data.length : null;
            return { url: epUrl, method: ep.method?.toUpperCase() || 'ALL', type, enabled: !ep.disabled, itemCount };
          });
        },
        enableEndpoint(epUrl: string, method?: string) {
          for (const ep of endpoints) { const u = typeof ep.url === 'string' ? ep.url : ep.url.source; if (u === epUrl && (!method || ep.method?.toUpperCase() === method.toUpperCase())) ep.disabled = false; }
        },
        disableEndpoint(epUrl: string, method?: string) {
          for (const ep of endpoints) { const u = typeof ep.url === 'string' ? ep.url : ep.url.source; if (u === epUrl && (!method || ep.method?.toUpperCase() === method.toUpperCase())) ep.disabled = true; }
        },
        enableAll() { for (const ep of endpoints) ep.disabled = false; },
        disableAll() { for (const ep of endpoints) ep.disabled = true; },

        setEndpointDelay(epUrl: string, value: EndpointDelay | null) {
          const ep = findEndpointByUrl(epUrl);
          if (!ep) throw new Error(`Endpoint not found: ${epUrl}`);
          mutateEndpointDelay(ep, value);
        },

        // Proxy control
        enableProxy() { proxyEnabled = true; },
        disableProxy() { proxyEnabled = false; },
        setProxyTarget(nameOrUrl: string) {
          if (proxyTargets && nameOrUrl in proxyTargets) proxyTarget = proxyTargets[nameOrUrl];
          else proxyTarget = nameOrUrl;
          proxyEnabled = true;
        },
        get isProxyEnabled() { return proxyEnabled; },
        get proxyTarget() { return proxyTarget; },
        get proxyTargets() { return proxyTargets; },

        // Scenario info
        listScenarios() { return Object.keys(scenarios); },
        get activeScenario() { return activeScenarioName; },

        // TUI
        async tui() { const { tui: tuiFn } = await import('./tui.js'); await tuiFn(mockrServer as unknown as MockrServer); },

        // In-memory replay sessions
        sessions: {
          create(name: string) {
            const s = memorySessions.create(name);
            return memorySessions.info(s);
          },
          list() {
            return memorySessions.list().map((s) => memorySessions.info(s));
          },
          get(id: string) {
            const s = memorySessions.get(id);
            if (!s) return undefined;
            return {
              ...memorySessions.info(s),
              entries: [...s.entries.entries()].map(([key, value]) => ({ key, ...value })),
            };
          },
          delete(id: string) {
            return memorySessions.delete(id);
          },
          activate(id: string, mode: 'record' | 'replay') {
            memorySessions.setActive(id, mode);
          },
          deactivate() {
            memorySessions.setActive(null, 'off');
          },
          clear(id: string) {
            memorySessions.clear(id);
          },
          get active() {
            const a = memorySessions.getActive();
            if (!a) return null;
            return { id: a.session.id, name: a.session.name, mode: a.mode };
          },
        },

        // Recorder
        get recorder() {
          if (!recorder) return null;
          const rec = recorder;
          return {
            async startSession(name: string, baseUrl: string) { const s = await rec.startSession(name, baseUrl); return { id: s.id, name: s.name, baseUrl: s.baseUrl }; },
            async stopSession(sessionId: string) { await rec.stopSession(sessionId); },
            async listSessions() {
              const sessions = await rec.listSessions();
              return sessions.map(s => ({ id: s.id, name: s.name, baseUrl: s.baseUrl, startedAt: s.startedAt, stoppedAt: s.stoppedAt, entryCount: s.entries.length }));
            },
            async loadSession(sessionId: string) {
              const s = await rec.loadSession(sessionId);
              return { id: s.id, name: s.name, entries: s.entries.map(e => ({ url: e.url, method: e.method, status: e.status, size: e.size })) };
            },
            async mapToFile(sid: string, eIds: string[], options?: { generateTypes?: boolean }) {
              const result = await fetch(`${url}/__mockr/map`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: sid, entryIds: eIds, generateTypes: options?.generateTypes }),
              });
              return result.json();
            },
          };
        },
      };

      // Print startup banner
      if (!config.tui) {
        const mockedUrls = endpoints
          .filter((ep) => !ep.disabled && typeof ep.url === 'string' && !ep.url.startsWith('/internal/'))
          .map((ep) => `${(ep.method || 'ALL').toUpperCase().padEnd(6)} ${ep.url}`);
        console.log(`\nmockr running at ${url}\n`);
        if (mockedUrls.length) { console.log(`  Mocked:`); for (const line of mockedUrls) console.log(`    ${line}`); }
        if (proxyTarget) console.log(`  Proxy:  ${proxyTarget}`);
        console.log();
      }

      resolvePromise(mockrServer as unknown as MockrServer<TEndpoints>);

      if (config.tui && process.stdin.isTTY) {
        setTimeout(() => (mockrServer as any).tui(), 0);
      }
    });

    server.on('error', reject);
  });
}
