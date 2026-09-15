import { HANDLER_SPEC_BRAND, type HandlerSpec } from './handler.js';
import type {
  EndpointDef,
  EndpointDelay,
  FileResult,
  HandlerContext,
  HandlerResult,
  MockrRequest,
  ParseableSchema,
} from './types.js';

/**
 * Response body the lib expects for a given URL. Array maps stay arrays;
 * everything else is the declared type as-is. Mirrors `CurrentEndpointBody`.
 */
export type GroupBody<TEndpoints, U extends keyof TEndpoints> =
  TEndpoints[U] extends readonly (infer T)[] ? T[] : TEndpoints[U];

/**
 * Extract `:name` path-param names from a URL pattern into a `{ name: string }`
 * map. Wildcard (`*`) segments capture nothing, so a pure-`*` URL yields `{}`.
 */
export type PathParams<U extends string> =
  U extends `${string}:${infer P}/${infer Rest}`
    ? { [K in P]: string } & PathParams<`/${Rest}`>
    : U extends `${string}:${infer P}`
      ? { [K in P]: string }
      : {};

/**
 * Handler return for a builder verb. The bare form returns the URL's declared
 * body directly; the `{ body }` form adds status/headers; the `raw` form is the
 * escape hatch for non-JSON payloads. All three keep `.body` checked against
 * the URL type.
 */
export type TypedResult<TEndpoints, U extends keyof TEndpoints> =
  | GroupBody<TEndpoints, U>
  | { body: GroupBody<TEndpoints, U>; status?: number; headers?: Record<string, string | string[]> }
  // Explicit-status escape: error responses, 204s, and `ctx.error/created/noContent`
  // opt out of body-shape checking (a 404 body isn't the success body).
  | { status: number; body?: unknown; headers?: Record<string, string | string[]> }
  | { raw: true; body: string | Buffer; status: number; headers: Record<string, string | string[]> }
  // `ctx.file(path)` — stream a file (with Range support) instead of a JSON body.
  | FileResult;

type ParamsOf<TParams extends ParseableSchema | undefined, U extends string> =
  TParams extends ParseableSchema<infer P extends Record<string, string>> ? P : PathParams<U>;

type QueryOf<TQuery extends ParseableSchema | undefined> =
  TQuery extends ParseableSchema<infer Q extends Record<string, unknown>> ? Q : Record<string, string | string[]>;

type BodyOf<TBody extends ParseableSchema | undefined> =
  TBody extends ParseableSchema<infer B> ? B : unknown;

/** Bare handler function — no request schemas, params inferred from the URL. */
export type VerbFn<TEndpoints, U extends keyof TEndpoints> = (
  req: MockrRequest<{ params: PathParams<U & string> }>,
  ctx: HandlerContext<TEndpoints, U>,
) => TypedResult<TEndpoints, U> | Promise<TypedResult<TEndpoints, U>>;

/** Full handler spec — optional request schemas flow into `req`. */
export interface VerbSpec<
  TEndpoints,
  U extends keyof TEndpoints,
  TBody extends ParseableSchema | undefined = undefined,
  TQuery extends ParseableSchema | undefined = undefined,
  TParams extends ParseableSchema | undefined = undefined,
  TScenarios extends readonly string[] = readonly string[],
> {
  body?: TBody;
  query?: TQuery;
  params?: TParams;
  delay?: EndpointDelay;
  /** Contract for this response, checked against the served body under `mockr({ verify })`. */
  responseSchema?: ParseableSchema;
  /**
   * The scenarios this verb offers, in either of two forms.
   *
   * **A name list** — `fn` stays the single handler and branches on
   * `req.scenario`, which narrows to the listed names. Use this when the
   * scenarios are variations of one flow (and when there are more of them than
   * you care to write presets for).
   *
   * **A preset map** — name to a static body/result or its own handler fn,
   * overriding `fn` when that name is selected.
   *
   * Either way the names are listed on `/__mockr/`, where one can be pinned
   * server-wide. A request selects one with the `x-mockr-scenario` header or
   * `?_scenario=<name>`; with neither, the pin applies, and with no pin `fn`
   * runs and `req.scenario` is `undefined`.
   */
  scenarios?:
    | TScenarios
    | Record<
        string,
        | TypedResult<TEndpoints, U>
        | ((
            req: ScenarioAwareRequest<TBody, TQuery, TParams, U, readonly string[]>,
            ctx: HandlerContext<TEndpoints, U>,
          ) => TypedResult<TEndpoints, U> | Promise<TypedResult<TEndpoints, U>>)
      >;
  fn: (
    req: ScenarioAwareRequest<TBody, TQuery, TParams, U, TScenarios>,
    ctx: HandlerContext<TEndpoints, U>,
  ) => TypedResult<TEndpoints, U> | Promise<TypedResult<TEndpoints, U>>;
}

/** The verb's `req`, with `scenario` narrowed to whatever names the spec declares. */
type ScenarioAwareRequest<
  TBody extends ParseableSchema | undefined,
  TQuery extends ParseableSchema | undefined,
  TParams extends ParseableSchema | undefined,
  U extends PropertyKey,
  TScenarios extends readonly string[],
> = MockrRequest<{
  body: BodyOf<TBody>;
  params: ParamsOf<TParams, U & string>;
  query: QueryOf<TQuery>;
  scenario: TScenarios[number];
}>;

type VerbArg<
  TEndpoints,
  U extends keyof TEndpoints,
  TBody extends ParseableSchema | undefined,
  TQuery extends ParseableSchema | undefined,
  TParams extends ParseableSchema | undefined,
  TScenarios extends readonly string[],
> = VerbFn<TEndpoints, U> | VerbSpec<TEndpoints, U, TBody, TQuery, TParams, TScenarios>;

const HTTP_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Verb = (typeof HTTP_VERBS)[number];

interface VerbEntry {
  verb: Verb;
  spec: HandlerSpec<any, any, any, any>;
  delay?: EndpointDelay;
  responseSchema?: ParseableSchema;
}

interface UrlEntry {
  url: string;
  data?: unknown;
  load?: (req: MockrRequest, ctx: HandlerContext<any>) => unknown | Promise<unknown>;
  verbs: VerbEntry[];
}

/**
 * Loader for `.data(url, fn)`: computes the store's value once on first access,
 * after which the store is owned (CRUD sticks). Gets the full `ctx` (incl.
 * `ctx.forward()`), so it can seed from upstream, a file, or inline.
 */
export type DataLoader<TEndpoints, U extends keyof TEndpoints> = (
  req: MockrRequest<{ params: PathParams<U & string> }>,
  ctx: HandlerContext<TEndpoints, U>,
) => GroupBody<TEndpoints, U> | Promise<GroupBody<TEndpoints, U>>;

/**
 * Coerce a handler's return into a `HandlerResult`. A value carrying a `body`
 * key (or `raw: true`) is already a result; anything else is treated as the
 * response body. Lets handlers `return data` instead of `return { body: data }`.
 */
function normalizeResult(out: unknown): HandlerResult {
  if (
    out !== null &&
    typeof out === 'object' &&
    ('body' in out || (out as { raw?: unknown }).raw === true || (out as { file?: unknown }).file === true)
  ) {
    return out as HandlerResult;
  }
  return { body: out };
}

function wrapFn(fn: (...args: never[]) => unknown): HandlerSpec['fn'] {
  return ((req, ctx) => {
    const out = (fn as (req: unknown, ctx: unknown) => unknown)(req, ctx);
    return out instanceof Promise ? out.then(normalizeResult) : normalizeResult(out);
  }) as HandlerSpec['fn'];
}

type AnyScenario =
  | unknown
  | ((req: unknown, ctx: unknown) => unknown);

/** Wrap `fn` so a selected scenario preset overrides it; otherwise `fn` runs. */
function withScenarios(
  fn: (req: unknown, ctx: unknown) => unknown,
  scenarios: Record<string, AnyScenario>,
): (req: unknown, ctx: unknown) => unknown {
  return (req, ctx) => {
    const { scenario: name } = req as { scenario?: string };
    if (name !== undefined && Object.prototype.hasOwnProperty.call(scenarios, name)) {
      const preset = scenarios[name];
      return typeof preset === 'function' ? (preset as (r: unknown, c: unknown) => unknown)(req, ctx) : preset;
    }
    return fn(req, ctx);
  };
}

function toSpec(def: VerbFn<any, any> | VerbSpec<any, any, any, any, any, any>): HandlerSpec<any, any, any, any> {
  if (typeof def === 'function') {
    return { [HANDLER_SPEC_BRAND]: true, fn: wrapFn(def) };
  }

  const baseFn = def.fn as (req: unknown, ctx: unknown) => unknown;
  const presets = def.scenarios !== undefined && !Array.isArray(def.scenarios)
    ? (def.scenarios as Record<string, AnyScenario>)
    : undefined;
  const scenarioNames = Array.isArray(def.scenarios)
    ? [...(def.scenarios as readonly string[])]
    : presets && Object.keys(presets);

  return {
    [HANDLER_SPEC_BRAND]: true,
    body: def.body,
    query: def.query,
    params: def.params,
    ...(scenarioNames ? { scenarioNames } : {}),
    fn: wrapFn(presets ? withScenarios(baseFn, presets) : baseFn),
  };
}

/**
 * URL-first builder for a group of mocks, typed against a single `Endpoints`
 * map. Each `.get/.post/...` call infers its response body from the URL's
 * declared type, its path params from the URL pattern, and types `ctx` against
 * the whole map. `.done()` collapses the registrations into `EndpointDef[]`,
 * merging multiple verbs on one URL into a single `methods` def.
 */
/**
 * Sub-paths registerable under prefix `P`: every key of the map that starts
 * with `P`, prefix stripped. `P = ''` yields every key unchanged.
 */
export type SubUrl<TEndpoints, P extends string> = {
  [K in keyof TEndpoints]: K extends `${P}${infer S}` ? S : never;
}[keyof TEndpoints];

/** The full map key a `(prefix, sub)` pair resolves to. */
export type FullKey<TEndpoints, P extends string, S extends string> = Extract<`${P}${S}`, keyof TEndpoints>;

/** Shared call signature for every verb method, resolving the URL through `P`. */
export interface VerbMethod<TEndpoints, P extends string, TSelf> {
  <
    S extends SubUrl<TEndpoints, P> & string,
    TBody extends ParseableSchema | undefined = undefined,
    TQuery extends ParseableSchema | undefined = undefined,
    TParams extends ParseableSchema | undefined = undefined,
    TScenarios extends readonly string[] = readonly string[],
  >(
    url: S,
    def: VerbArg<TEndpoints, FullKey<TEndpoints, P, S>, TBody, TQuery, TParams, TScenarios>,
  ): TSelf;
}

export interface MockGroup<TEndpoints, P extends string = ''> {
  get: VerbMethod<TEndpoints, P, MockGroup<TEndpoints, P>>;
  post: VerbMethod<TEndpoints, P, MockGroup<TEndpoints, P>>;
  put: VerbMethod<TEndpoints, P, MockGroup<TEndpoints, P>>;
  patch: VerbMethod<TEndpoints, P, MockGroup<TEndpoints, P>>;
  delete: VerbMethod<TEndpoints, P, MockGroup<TEndpoints, P>>;
  /**
   * Register an in-memory store with default CRUD, seeded and typed by the map.
   * Pass a **function** instead of a static seed to compute the value once on
   * first access (e.g. from `ctx.forward()`), then own it (CRUD sticks). A URL
   * with path params keeps one store per resolved param-set.
   */
  data<S extends SubUrl<TEndpoints, P> & string>(
    url: S,
    seed:
      | TEndpoints[FullKey<TEndpoints, P, S>]
      | DataLoader<TEndpoints, FullKey<TEndpoints, P, S>>,
  ): MockGroup<TEndpoints, P>;
  /** Scope every later registration under an additional URL prefix. */
  prefix<P2 extends string>(prefix: P2): MockGroup<TEndpoints, `${P}${P2}`>;
  /** Collapse registrations into `EndpointDef[]` for `mockr({ endpoints })`. */
  done(): EndpointDef<TEndpoints>[];
}

/** Options for `mockGroup({ ... })`. */
export interface MockGroupOptions {
  /**
   * Domain this group's endpoints belong to. Stamped on every def the builder
   * emits, so `/__mockr/` can group routes and scenario pins by it. Purely
   * metadata — matching and dispatch ignore it. Omit it and mockr derives a
   * domain from each URL instead.
   */
  name?: string;
}

export function mockGroup<TEndpoints = Record<string, unknown>>(
  options: MockGroupOptions = {},
): MockGroup<TEndpoints, ''> {
  const order: string[] = [];
  const byUrl = new Map<string, UrlEntry>();
  let pfx = '';

  function entryFor(url: string): UrlEntry {
    let entry = byUrl.get(url);
    if (!entry) {
      entry = { url, verbs: [] };
      byUrl.set(url, entry);
      order.push(url);
    }
    return entry;
  }

  function addVerb(verb: Verb, url: string, def: VerbFn<any, any> | VerbSpec<any, any, any, any, any, any>): void {
    const entry = entryFor(url);
    if (entry.verbs.some((v) => v.verb === verb)) {
      throw new Error(`mockGroup: duplicate ${verb} ${url}`);
    }
    const delay = typeof def === 'function' ? undefined : def.delay;
    const responseSchema = typeof def === 'function' ? undefined : def.responseSchema;
    entry.verbs.push({ verb, spec: toSpec(def), delay, responseSchema });
  }

  function responseSchemasOf(verbs: VerbEntry[]): Partial<Record<Verb, ParseableSchema>> | undefined {
    const map: Partial<Record<Verb, ParseableSchema>> = {};
    let any = false;
    for (const v of verbs) {
      if (v.responseSchema) {
        map[v.verb] = v.responseSchema;
        any = true;
      }
    }
    return any ? map : undefined;
  }

  const group: MockGroup<TEndpoints, string> = {
    get(url, def) {
      addVerb('GET', pfx + (url as string), def as never);
      return group;
    },
    post(url, def) {
      addVerb('POST', pfx + (url as string), def as never);
      return group;
    },
    put(url, def) {
      addVerb('PUT', pfx + (url as string), def as never);
      return group;
    },
    patch(url, def) {
      addVerb('PATCH', pfx + (url as string), def as never);
      return group;
    },
    delete(url, def) {
      addVerb('DELETE', pfx + (url as string), def as never);
      return group;
    },
    data(url, seed) {
      const fullUrl = pfx + (url as string);
      const entry = entryFor(fullUrl);
      if (entry.data !== undefined) {
        throw new Error(`mockGroup: duplicate data store ${fullUrl}`);
      }
      if (typeof seed === 'function') {
        // Loader function — run once on first access (per partition), then owned.
        entry.data = [];
        entry.load = seed as UrlEntry['load'];
      } else {
        entry.data = seed;
      }
      return group;
    },
    prefix(p) {
      pfx += p as string;
      return group as never;
    },
    done() {
      const defs: EndpointDef<TEndpoints>[] = [];
      const stamp = (def: Record<string, unknown>): Record<string, unknown> =>
        options.name === undefined ? def : { ...def, group: options.name };

      for (const url of order) {
        const entry = byUrl.get(url)!;
        const hasData = entry.data !== undefined;
        const { verbs } = entry;
        const responseSchemas = responseSchemasOf(verbs);

        if (hasData) {
          const def: Record<string, unknown> = { url, data: entry.data };
          if (entry.load !== undefined) def.load = entry.load;
          if (verbs.length > 0) {
            def.methods = Object.fromEntries(verbs.map((v) => [v.verb, v.spec]));
          }
          if (responseSchemas) def.responseSchemas = responseSchemas;
          defs.push(stamp(def) as EndpointDef<TEndpoints>);
          continue;
        }

        if (verbs.length === 1) {
          const [only] = verbs;
          const def: Record<string, unknown> = { url, method: only.verb, handler: only.spec };
          if (only.delay !== undefined) def.delay = only.delay;
          if (responseSchemas) def.responseSchemas = responseSchemas;
          defs.push(stamp(def) as EndpointDef<TEndpoints>);
          continue;
        }

        const methods = Object.fromEntries(verbs.map((v) => [v.verb, v.spec]));
        const def: Record<string, unknown> = { url, methods };
        if (responseSchemas) def.responseSchemas = responseSchemas;
        defs.push(stamp(def) as EndpointDef<TEndpoints>);
      }

      return defs;
    },
  };

  return group as MockGroup<TEndpoints, ''>;
}
