import { createMatcher, type MatchFn } from '../router.js';
import { createListHandle, type ListHandle } from '../list-handle.js';
import { createRecordHandle, type RecordHandle } from '../record-handle.js';
import { isHandlerSpec, type HandlerSpec } from '../handler.js';
import { groupOf } from '../scenario-registry.js';
import type {
  EndpointDef,
  EndpointDelay,
  FaultConfig,
  HandlerContext,
  HandlerResult,
  MockrRequest,
} from '../types.js';

/**
 * The registry the browser runtime dispatches against: one `Route` per
 * endpoint definition, holding the store handles and the runtime knobs the
 * control panel turns (enabled, delay, fault).
 *
 * Deliberately not `InternalEndpoint` (`control-routes.ts`): that shape carries
 * the node server's proxy, recorder, ws and partition state. The two meet in
 * `toInternalEndpoints()`, which adapts a `Route` for the shared OpenAPI
 * generator so the export can't drift from the node one.
 */

export type AnyHandler = (req: MockrRequest, ctx: HandlerContext) => HandlerResult | Promise<HandlerResult>;

export type HandlerSchemas = Pick<HandlerSpec, 'body' | 'query' | 'params'>;

/** One store per resolved param-set, for a `.data` endpoint on a param'd URL. */
export interface DataPartition {
  list: ListHandle<Record<string, unknown>> | null;
  record: RecordHandle<object> | null;
  loaded: boolean;
  loading: Promise<void> | null;
}

export interface Route {
  url: string;
  matcher: MatchFn;
  /** Matches the `/{id}` item sub-path of a param'd store; `null` when not one. */
  itemMatcher: MatchFn | null;
  /** Verb filter for the single-handler form (`{ url, method, handler }`). */
  method?: string;
  /** Verb → handler, from a `methods` map or a one-verb `handler` def. */
  handlers: Map<string, AnyHandler>;
  /** The handlers the config declared, so a reset or scenario switch restores them. */
  baselineHandlers: Map<string, AnyHandler>;
  schemas: Map<string, HandlerSchemas>;
  list: ListHandle<Record<string, unknown>> | null;
  record: RecordHandle<object> | null;
  idKey: string;
  group: string;
  load?: (req: MockrRequest, ctx: HandlerContext) => unknown | Promise<unknown>;
  loaded: boolean;
  loading: Promise<void> | null;
  /** The seed for a partitioned store: a value to clone, or a loader to run. */
  seed?: unknown;
  /** Set only for a `.data` store on a param'd URL (ADR-0002). */
  partitions: Map<string, DataPartition> | null;
  /** Turned off from the panel — its requests go to the network instead. */
  disabled: boolean;
  delay?: EndpointDelay;
  baselineDelay?: EndpointDelay;
  fault?: FaultConfig;
}

function toHandler(spec: unknown): { fn: AnyHandler; schemas: HandlerSchemas } {
  if (isHandlerSpec(spec)) {
    return { fn: spec.fn as AnyHandler, schemas: { body: spec.body, query: spec.query, params: spec.params } };
  }

  return { fn: spec as AnyHandler, schemas: {} };
}

export function buildRoutes<TEndpoints>(defs: EndpointDef<TEndpoints>[]): Route[] {
  return defs.map((def) => {
    const d = def as Record<string, unknown>;

    if (typeof def.url !== 'string') {
      throw new Error('mockr browser runtime: RegExp endpoint urls are not supported');
    }
    for (const unsupported of ['dataFile', 'file', 'ws'] as const) {
      if (d[unsupported] !== undefined) {
        throw new Error(
          `mockr browser runtime: '${unsupported}' endpoints need a filesystem or a socket (${def.url})`,
        );
      }
    }

    const data = d.data;
    // ADR-0002: a `.data` store on a param'd URL keeps one store per resolved
    // param-set, or one project's writes land in another project's reads.
    const partitioned = data !== undefined && def.url.includes(':');

    const route: Route = {
      url: def.url,
      matcher: createMatcher(def.url),
      // `__item` is the id segment; the name cannot collide with a user's
      // `:param` because a URL pattern cannot declare a double underscore twice.
      itemMatcher: partitioned ? createMatcher(`${def.url.replace(/\/$/, '')}/:__item`) : null,
      method: typeof d.method === 'string' ? d.method.toUpperCase() : undefined,
      handlers: new Map(),
      baselineHandlers: new Map(),
      schemas: new Map(),
      list: null,
      record: null,
      idKey: typeof d.idKey === 'string' ? d.idKey : 'id',
      group: groupOf(def as { url: unknown; group?: string }),
      loaded: false,
      loading: null,
      partitions: partitioned ? new Map() : null,
      disabled: false,
      delay: d.delay as EndpointDelay | undefined,
      baselineDelay: d.delay as EndpointDelay | undefined,
    };

    if (d.handler !== undefined) {
      const { fn, schemas } = toHandler(d.handler);
      const verb = route.method ?? 'GET';
      route.handlers.set(verb, fn);
      route.schemas.set(verb, schemas);
    }

    if (d.methods !== undefined) {
      for (const [rawVerb, spec] of Object.entries(d.methods as Record<string, unknown>)) {
        const verb = rawVerb.toUpperCase();
        const { fn, schemas } = toHandler(spec);
        route.handlers.set(verb, fn);
        route.schemas.set(verb, schemas);
      }
    }

    for (const [verb, fn] of route.handlers) route.baselineHandlers.set(verb, fn);

    if (typeof d.load === 'function') {
      route.load = d.load as Route['load'];
    }

    if (partitioned) {
      // No handle up front: each param-set builds its own on first access, from
      // a clone of this seed or from the loader run with that request.
      route.seed = route.load ?? data;
    } else if (Array.isArray(data)) {
      route.list = createListHandle(data as Record<string, unknown>[], { idKey: route.idKey });
    } else if (typeof data === 'object' && data !== null) {
      route.record = createRecordHandle(data as object);
    }

    return route;
  });
}

/** Stable key for a resolved param-set (order-independent). */
export function partitionKey(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&');
}

/** Param names a `:name` URL pattern declares. */
export function paramNames(pattern: string): string[] {
  return (pattern.match(/:([A-Za-z0-9_]+)/g) ?? []).map((match) => match.slice(1));
}

export function getOrCreatePartition(route: Route, key: string): DataPartition {
  let partition = route.partitions!.get(key);
  if (!partition) {
    partition = { list: null, record: null, loaded: false, loading: null };
    route.partitions!.set(key, partition);
  }

  return partition;
}

/** Build a partition's handle from a seed, list vs record by shape. */
export function fillPartition(route: Route, partition: DataPartition, value: unknown): void {
  if (Array.isArray(value)) {
    partition.list = createListHandle(value as Record<string, unknown>[], { idKey: route.idKey });
  } else if (value && typeof value === 'object') {
    partition.record = createRecordHandle(value as object);
  } else {
    // A primitive seed still needs a handle, so it rides inside a record.
    partition.record = createRecordHandle({ value } as object);
  }
}

/** Default CRUD against one partition's handle. */
export function partitionCrud(
  route: Route,
  partition: DataPartition,
  method: string,
  itemId: string | null,
  body: unknown,
): HandlerResult | null {
  if (partition.record && !itemId) {
    const rec = partition.record;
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

  const list = partition.list;
  if (!list) return null;

  if (method === 'GET' && !itemId) return { status: 200, body: list.data };
  if (method === 'GET' && itemId) {
    const item = list.findById(itemId);

    return item ? { status: 200, body: item } : { status: 404, body: { error: 'Not found' } };
  }
  if (method === 'POST' && !itemId) {
    const item = asCrudObject(body);
    if (!(route.idKey in item) || item[route.idKey] == null) item[route.idKey] = list.nextId();

    return { status: 201, body: list.insert(item) };
  }
  if ((method === 'PUT' || method === 'PATCH') && itemId) {
    if (!list.findById(itemId)) return { status: 404, body: { error: 'Not found' } };

    return { status: 200, body: list.update(itemId, asCrudObject(body)) };
  }
  if (method === 'DELETE' && itemId) {
    return list.remove(itemId)
      ? { status: 200, body: { deleted: true } }
      : { status: 404, body: { error: 'Not found' } };
  }

  return null;
}

/** Back to the state the config declared: stores, handlers, delay, fault. */
export function resetRoute(route: Route): void {
  route.list?.reset();
  route.record?.reset();
  // Partitions re-seed on next access, so dropping them is the reset.
  route.partitions?.clear();
  route.handlers = new Map(route.baselineHandlers);
  route.delay = route.baselineDelay;
  route.fault = undefined;
  route.loaded = false;
  route.loading = null;
}

export function routeType(route: Route): 'data' | 'handler' | 'static' {
  if (route.list || route.record || route.partitions) return 'data';

  return 'handler';
}

/** Verbs a route answers: its declared handlers, else the default CRUD matrix. */
export function routeVerbs(route: Route): string[] {
  if (route.handlers.size > 0 && !route.list && !route.record && !route.partitions) {
    return [...route.handlers.keys()];
  }
  if (route.list || route.partitions) {
    const crud = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

    return [...new Set([...crud, ...route.handlers.keys()])];
  }
  if (route.record) {
    const crud = ['GET', 'PATCH', 'PUT', 'DELETE'];

    return [...new Set([...crud, ...route.handlers.keys()])];
  }

  return [...route.handlers.keys()];
}

export function asCrudObject(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** Default CRUD over a list store: the collection path, plus its `/{id}` items. */
export function listCrud(route: Route, method: string, path: string, body: unknown): HandlerResult | null {
  const list = route.list;
  if (!list) return null;
  const isCollection = path === route.url;
  const itemId = !isCollection && path.startsWith(route.url + '/') ? path.slice(route.url.length + 1) : null;

  if (method === 'GET' && isCollection) return { status: 200, body: list.data };
  if (method === 'GET' && itemId) {
    const item = list.findById(itemId);

    return item ? { status: 200, body: item } : { status: 404, body: { error: 'Not found' } };
  }
  if (method === 'POST' && isCollection) {
    const item = asCrudObject(body);
    if (!(route.idKey in item) || item[route.idKey] == null) item[route.idKey] = list.nextId();

    return { status: 201, body: list.insert(item) };
  }
  if ((method === 'PUT' || method === 'PATCH') && itemId) {
    if (!list.findById(itemId)) return { status: 404, body: { error: 'Not found' } };

    return { status: 200, body: list.update(itemId, asCrudObject(body)) };
  }
  if (method === 'DELETE' && itemId) {
    return list.remove(itemId)
      ? { status: 200, body: { deleted: true } }
      : { status: 404, body: { error: 'Not found' } };
  }

  return null;
}

/** Default CRUD over a record store — no `/{id}` sub-path. */
export function recordCrud(route: Route, method: string, path: string, body: unknown): HandlerResult | null {
  const rec = route.record;
  if (!rec || path !== route.url) return null;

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
