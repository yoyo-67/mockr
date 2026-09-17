import { checkDelayValue, checkFaultValue } from '../config-validator.js';
import { generateOpenApi } from '../openapi-generator.js';
import { siteStates, type ScenarioPins, type ScenarioSite } from '../scenario-registry.js';
import type { InternalEndpoint } from '../control-routes.js';
import type { RequestLog } from '../request-log.js';
import type { EndpointDelay, FaultConfig } from '../types.js';
import { routeType, routeVerbs, type Route } from './routes.js';

/**
 * The `/__mockr/*` control API, answered inside the worker.
 *
 * The control panel is a pure fetch client of these routes (see
 * `src/ui/app/api.ts`), so serving them here is what makes every panel page
 * work with no server running. Same paths, same payload shapes as the node
 * server — the panel cannot tell which one it is talking to.
 */

export interface BrowserControlDeps {
  routes: Route[];
  requestLog: RequestLog;
  scenarioNames: string[];
  scenarioSites: ScenarioSite[];
  pins: ScenarioPins;
  getActiveScenario(): string | null;
  /** The fallback pin that applies when a request names no scenario of its own. */
  getGlobalPin(): string | null;
  setGlobalPin(name: string | null): void;
  applyScenario(name: string): void;
  getGlobalDelay(): EndpointDelay | undefined;
  setGlobalDelay(value: EndpointDelay | undefined): void;
  getGlobalFault(): FaultConfig | null;
  setGlobalFault(value: FaultConfig | null): void;
  reset(): void;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
  });

const notFound = (message: string): Response => json({ error: message }, 404);

function findRoute(routes: Route[], url: string): Route | undefined {
  return routes.find((route) => route.url === url);
}

/** A `Route` seen through the node server's endpoint shape, for shared code. */
function toInternalEndpoint(route: Route): InternalEndpoint {
  const type = routeType(route);

  return {
    url: route.url,
    method: route.method,
    matcher: route.matcher,
    listHandle: route.list,
    staticBody: route.record?.data,
    staticResponse: { status: 200, headers: {}, body: undefined },
    activeHandler: null,
    idKey: route.idKey,
    isData: type === 'data',
    isHandler: type === 'handler',
    isStatic: false,
    disabled: route.disabled,
    handlerFn: null,
    schemas: route.schemas.get(route.method ?? 'GET') ?? null,
    group: route.group,
    ...(route.handlers.size > 0
      ? { methods: Object.fromEntries([...route.schemas].map(([verb, schemas]) => [verb, schemas])) as InternalEndpoint['methods'] }
      : {}),
  } as InternalEndpoint;
}

function endpointRows(deps: BrowserControlDeps): unknown[] {
  return deps.routes.map((route) => ({
    url: route.url,
    method: route.method ?? 'ALL',
    verbs: routeVerbs(route),
    type: routeType(route),
    enabled: !route.disabled,
    itemCount: route.list ? route.list.data.length : null,
    filePath: null,
    delay: route.delay ?? null,
    fault: route.fault ?? null,
    group: route.group,
    hasParams: route.url.includes(':'),
  }));
}

function delayState(deps: BrowserControlDeps): unknown {
  return {
    global: deps.getGlobalDelay() ?? null,
    endpoints: deps.routes
      .filter((route) => route.delay !== undefined)
      .map((route) => ({ url: route.url, method: route.method ?? 'ALL', delay: route.delay ?? null })),
  };
}

function faultState(deps: BrowserControlDeps): unknown {
  return {
    global: deps.getGlobalFault(),
    endpoints: deps.routes
      .filter((route) => route.fault !== undefined)
      .map((route) => ({ url: route.url, method: route.method ?? 'ALL', fault: route.fault ?? null })),
  };
}

function storeState(route: Route): unknown {
  if (route.list) return { url: route.url, kind: 'list', data: route.list.data };
  if (route.record) return { url: route.url, kind: 'record', data: route.record.data };
  // One store per param-set, so there is no single body to show or replace —
  // read-only here, as on the server.
  if (route.partitions) {
    return {
      url: route.url,
      kind: 'partitioned',
      data: [...route.partitions.keys()],
    };
  }

  return { url: route.url, kind: 'none', data: null };
}

/** `{ rate, status, body? }` with the server's defaults filled in. */
function normalizeFault(value: Record<string, unknown>): FaultConfig {
  return {
    rate: value.rate as number,
    status: (value.status as number | undefined) ?? 500,
    ...(value.body !== undefined ? { body: value.body } : {}),
  };
}

/**
 * Answers a `/__mockr/*` request, or returns `null` when the path is not a
 * control route (the panel's HTML and assets are served separately).
 */
export async function handleControlRequest(
  request: Request,
  deps: BrowserControlDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path !== '/__mockr' && !path.startsWith('/__mockr/')) return null;

  const readJson = async (): Promise<Record<string, unknown>> => {
    const text = await request.clone().text();
    if (text === '') return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  if (path === '/__mockr/health' && (method === 'GET' || method === 'HEAD')) {
    return json({ ok: true });
  }

  if (path === '/__mockr/endpoints' && method === 'GET') {
    return json(endpointRows(deps));
  }

  if (path === '/__mockr/state' && method === 'GET') {
    return json({
      scenarios: deps.scenarioNames,
      activeScenario: deps.getActiveScenario(),
      requestScenario: {
        global: deps.getGlobalPin(),
        endpoints: siteStates(deps.scenarioSites, deps.pins),
      },
    });
  }

  if (path === '/__mockr/endpoints/toggle' && method === 'POST') {
    const body = await readJson();
    const route = findRoute(deps.routes, String(body.url));
    if (!route) return notFound(`No endpoint for ${String(body.url)}`);
    route.disabled = body.enabled === false;

    return json({ url: route.url, enabled: !route.disabled });
  }

  if (path === '/__mockr/delay') {
    if (method === 'GET') return json(delayState(deps));
    if (method === 'PUT') {
      const body = await readJson();
      const value = body.value;
      if (value === null) {
        deps.setGlobalDelay(undefined);

        return json(delayState(deps));
      }
      const problem = checkDelayValue(value);
      if (problem) return json({ error: problem }, 400);
      deps.setGlobalDelay(value as EndpointDelay);

      return json(delayState(deps));
    }
    if (method === 'DELETE') {
      deps.setGlobalDelay(undefined);

      return json(delayState(deps));
    }
  }

  if (path === '/__mockr/fault') {
    if (method === 'GET') return json(faultState(deps));
    if (method === 'PUT') {
      const body = await readJson();
      const problem = checkFaultValue(body);
      if (problem) return json({ error: problem }, 400);
      deps.setGlobalFault(normalizeFault(body));

      return json(faultState(deps));
    }
    if (method === 'DELETE') {
      deps.setGlobalFault(null);

      return json(faultState(deps));
    }
  }

  const perEndpoint = path.match(/^\/__mockr\/endpoints\/(.+)\/(delay|fault|data)$/);
  if (perEndpoint) {
    const [, rawUrl, knob] = perEndpoint;
    const route = findRoute(deps.routes, decodeURIComponent(rawUrl));
    if (!route) return notFound(`No endpoint for ${decodeURIComponent(rawUrl)}`);

    if (knob === 'delay') {
      if (method === 'PUT') {
        const body = await readJson();
        const problem = checkDelayValue(body.value);
        if (problem) return json({ error: problem }, 400);
        route.delay = body.value as EndpointDelay;

        return json({ url: route.url, delay: route.delay });
      }
      if (method === 'DELETE') {
        route.delay = undefined;

        return json({ url: route.url, delay: null });
      }
    }

    if (knob === 'fault') {
      if (method === 'PUT') {
        const body = await readJson();
        const problem = checkFaultValue(body);
        if (problem) return json({ error: problem }, 400);
        route.fault = normalizeFault(body);

        return json({ url: route.url, fault: route.fault });
      }
      if (method === 'DELETE') {
        route.fault = undefined;

        return json({ url: route.url, fault: null });
      }
    }

    if (knob === 'data') {
      if (method === 'GET') return json(storeState(route));
      if (method === 'PUT') {
        const body = await readJson();
        const data = body.data;
        if (route.partitions) {
          return json({ error: `Endpoint ${route.url} keeps one store per param-set — read-only here` }, 400);
        }
        if (route.list) {
          if (!Array.isArray(data)) return json({ error: 'A list store takes an array' }, 400);
          route.list.data = data as Record<string, unknown>[];

          return json(storeState(route));
        }
        if (route.record) {
          if (typeof data !== 'object' || data === null || Array.isArray(data)) {
            return json({ error: 'A record store takes an object' }, 400);
          }
          route.record.replace(data as object);

          return json(storeState(route));
        }

        return json({ error: `Endpoint ${route.url} has no data store` }, 400);
      }
    }
  }

  if (path === '/__mockr/requests') {
    if (method === 'GET') {
      const limit = url.searchParams.get('limit');
      const entries = deps.requestLog.entries(limit === null ? undefined : Number(limit));

      return json({ capacity: deps.requestLog.capacity, entries });
    }
    if (method === 'DELETE') {
      deps.requestLog.clear();

      return json({ cleared: true });
    }
  }

  if (path === '/__mockr/target' && (method === 'GET' || method === 'PUT')) {
    // There is no proxy target in a browser: an unmocked request goes to
    // whatever the app was already talking to. Reported as disabled, with the
    // runtime named, so the panel can say that rather than claiming a 404.
    return json({ target: null, targets: null, enabled: false, runtime: 'worker' });
  }

  if (path === '/__mockr/reset' && method === 'POST') {
    deps.reset();

    return json({ reset: true });
  }

  if (path === '/__mockr/scenario' && method === 'POST') {
    const body = await readJson();
    const name = String(body.name);
    if (!deps.scenarioNames.includes(name)) return notFound(`No scenario named ${name}`);
    deps.applyScenario(name);

    return json({ activeScenario: name });
  }

  if (path === '/__mockr/request-scenario') {
    if (method === 'POST') {
      const body = await readJson();
      const name = body.name === null ? null : String(body.name);
      if (body.url === undefined) {
        deps.setGlobalPin(name);

        return json({ global: name });
      }
      const site = deps.scenarioSites.find(
        (candidate) =>
          candidate.url === body.url &&
          (body.method === undefined || candidate.method === String(body.method).toUpperCase()),
      );
      if (!site) return notFound(`No scenarios declared for ${String(body.url)}`);
      if (name === null) deps.pins.clear(site.url, site.method);
      else deps.pins.set(site.url, site.method, name);

      return json({ url: site.url, method: site.method, name });
    }
    if (method === 'DELETE') {
      deps.pins.clearAll();
      deps.setGlobalPin(null);

      return json({ cleared: true });
    }
  }

  if (path === '/__mockr/openapi.json' && method === 'GET') {
    // The generator detects record-shaped endpoints by identity, so the same
    // adapted object has to be both the list entry and the map key.
    const adapted = deps.routes.map((route) => ({ route, endpoint: toInternalEndpoint(route) }));
    const recordHandles = new Map(
      adapted.filter(({ route }) => route.record).map(({ endpoint, route }) => [endpoint, route.record]),
    );

    return json(
      generateOpenApi(adapted.map(({ endpoint }) => endpoint), { serverUrl: url.origin, recordHandles }),
    );
  }

  return json({ error: `Unknown control route: ${method} ${path}` }, 404);
}
