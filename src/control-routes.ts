import type { ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import type { Recorder } from './recorder.js';
import type { MemorySessionStore, FilterCategory } from './memory-session.js';
import type { MatchFn } from './router.js';
import type { MockrRequest, HandlerResult, HandlerContext, ParseableSchema, EndpointDelay, FaultConfig } from './types.js';
import type { HandlerSpec } from './handler.js';
import type { ListHandle } from './list-handle.js';
import { createListHandle } from './list-handle.js';
import { createRecordHandle, type RecordHandle } from './record-handle.js';
import type { WsRuntime } from './ws-runtime.js';
import { createMatcher } from './router.js';
import { generateInterface, urlToFileName, urlToTypeName } from './type-generator.js';
import { generateOpenApi } from './openapi-generator.js';
import { deriveGroup } from './scenario-registry.js';
import { renderShell, findUiPage, readUiAsset } from './ui/shell.js';
import type { ScenarioSiteState } from './scenario-registry.js';
import { renderSwaggerPage } from './swagger-page.js';
import { sendCorsJson, handleCorsOptions } from './http-utils.js';
import { checkDelayValue } from './config-validator.js';
import { addEndpointToServerFile, removeEndpointFromServerFile, updateUrlInServerFile, changeToHandlerInServerFile } from './server-file-patcher.js';
import { writeJsonFile } from './json-file.js';

/** Raw HTTP response shape used by static/legacy code paths. */
export interface StaticResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface InternalEndpoint {
  url: string | RegExp;
  method?: string;
  matcher: MatchFn;
  /** List handle when the endpoint is array-shaped data; null for handler/static. */
  listHandle: ListHandle<Record<string, unknown>> | null;
  /**
   * Single-object body for static/record endpoints. Mutated by control-routes
   * (PATCH/PUT/DELETE) and read at request time.
   */
  staticBody: unknown;
  /** Pre-computed response for static endpoints. */
  staticResponse: StaticResponse;
  /** Active handler — may be swapped at runtime by scenarios. */
  activeHandler: ((req: MockrRequest, ctx: HandlerContext<any>) => HandlerResult | Promise<HandlerResult>) | null;
  idKey: string;
  isData: boolean;
  isHandler: boolean;
  isStatic: boolean;
  disabled: boolean;
  /** The handler the endpoint was originally configured with. Used by `reset()`. */
  handlerFn: ((req: MockrRequest, ctx: HandlerContext<any>) => HandlerResult | Promise<HandlerResult>) | null;
  schemas: { body?: ParseableSchema; query?: ParseableSchema; params?: ParseableSchema } | null;
  filePath?: string;
  /** Per-verb handler overlay; takes precedence over default CRUD/handler dispatch. */
  methods?: Partial<Record<string, HandlerSpec<any, any, any, any>>>;
  /**
   * Per-endpoint delay applied before handler dispatch when the endpoint matches.
   * `undefined` = no override (global `delay()` middleware applies if present);
   * `EndpointDelay` (including `0`) = explicit value, overrides global delay.
   * See ADR-0001.
   */
  delay?: EndpointDelay;
  /** Original `delay` declared in the config; used to restore on scenario switch / reset. */
  baselineDelay?: EndpointDelay;
  /**
   * Runtime fault injection for this endpoint (`PUT /__mockr/endpoints/:url/fault`).
   * Wins over the global fault, never additive. Cleared by a reset.
   */
  fault?: FaultConfig;
  /**
   * Domain this endpoint belongs to: the name `mockGroup(name, …)` declared, or
   * one derived from the URL. Used for grouping in the panel and as the
   * operation's OpenAPI tag — never by matching.
   */
  group?: string;
  /** WebSocket runtime when the endpoint was declared with `ws: ws({...})`. */
  wsRuntime?: WsRuntime;
  /**
   * Loader (from `.data(url, fn)`). Runs once on first access to fill the store,
   * then the store is owned (CRUD mutations stick). `null` for a static `data`
   * store. For a partitioned endpoint the loader runs once **per partition**.
   */
  load?: ((req: MockrRequest, ctx: HandlerContext<any>) => unknown | Promise<unknown>) | null;
  /** True once the loader has filled the store (or any write occurred). */
  hydrated?: boolean;
  /** In-flight load promise — concurrent first reads share it (loader runs once). */
  hydrating?: Promise<void> | null;
  /**
   * Per-resolved-param-set store partitions (ADR-0002). Present only on data
   * endpoints whose URL has path params (`/projects/:projectId/companies/`):
   * each distinct param-set gets its own owned store. Paramless data endpoints
   * keep the single `listHandle`/`recordHandle` path and leave this undefined.
   */
  partitions?: Map<string, DataPartition>;
  /** Matches `<pattern>/:__item` — used to route item ops on a partitioned collection. */
  itemMatcher?: MatchFn;
  /** Seed template for partitioned data — cloned per new partition (static seed). */
  seed?: unknown;
}

/** One owned store for a single resolved param-set of a partitioned data endpoint. */
export interface DataPartition {
  listHandle: ListHandle<Record<string, unknown>> | null;
  recordHandle: RecordHandle<object> | null;
  hydrated: boolean;
  hydrating: Promise<void> | null;
}

interface ControlRoutesConfig {
  recorder: Recorder | null;
  endpoints: InternalEndpoint[];
  mocksDir: string;
  serverFile: string | null;
  scenarios: Record<string, unknown>;
  /** Name of the scenario applied last, surfaced on the landing page. */
  activeScenario: string | null;
  /** Per-request scenario names declared across every verb spec. */
  requestScenarios: string[];
  /** Name pinned via `POST /__mockr/request-scenario`, or null. */
  pinnedRequestScenario: string | null;
  /** Every scenario-declaring site with its group and current pin (ADR-0003). */
  scenarioSites: ScenarioSiteState[];
  memorySessions: MemorySessionStore;
  /** Per-endpoint record handles owned by the server. Populated when the
   *  recorder maps a non-array body so the handle is reachable via
   *  `server.endpoint(url)`. */
  recordHandles: Map<InternalEndpoint, RecordHandle<object>>;
}



/** HTML response with the same CORS header every control route sends. */
function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(html);
}

/** Verbs an endpoint actually serves, as the UI lists them. */
export function endpointVerbs(ep: InternalEndpoint): string[] {
  if (ep.wsRuntime) return ['WS'];
  if (ep.methods) return Object.keys(ep.methods).map((v) => v.toUpperCase());
  if (ep.isData) return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  if (ep.isHandler && ep.method) return [ep.method.toUpperCase()];
  return [(ep.method || 'GET').toUpperCase()];
}

/**
 * Handles all `/__mockr/*` control routes. Returns true if the route was handled.
 */
export async function handleControlRoute(
  path: string,
  method: string,
  body: unknown,
  res: ServerResponse,
  config: ControlRoutesConfig,
): Promise<boolean> {
  const {
    recorder, endpoints, mocksDir, serverFile, scenarios, activeScenario, memorySessions, recordHandles,
    pinnedRequestScenario, scenarioSites,
  } = config;

  // Scenario switching
  if (path === '/__mockr/scenario' && method === 'POST') {
    return false; // handled separately in server.ts
  }

  // UI — the React control panel. Every page route serves the same shell; the
  // bundle reads the path and renders that page, so deep links keep working.
  if ((path === '/__mockr' || path === '/__mockr/') && method === 'GET') {
    sendHtml(res, renderShell(findUiPage('')!));
    return true;
  }

  if ((path === '/__mockr/ui/app.js' || path === '/__mockr/ui/app.css') && method === 'GET') {
    const name = path.endsWith('.css') ? 'app.css' : 'app.js';
    const asset = await readUiAsset(name);
    if (!asset) {
      sendCorsJson(res, 500, { error: `UI asset ${name} is missing — run \`npm run build:ui\`` });
      return true;
    }

    // Each panel page is its own document, so the bundle is requested on every
    // navigation: revalidate by ETag (304, no bytes) and gzip the first hit.
    if (res.req?.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, { ETag: asset.etag, 'Cache-Control': 'no-cache' });
      res.end();
      return true;
    }

    const acceptsGzip = String(res.req?.headers['accept-encoding'] ?? '').includes('gzip');
    const body = acceptsGzip ? asset.gzipped : asset.body;
    res.writeHead(200, {
      'Content-Type': asset.contentType,
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-cache',
      ETag: asset.etag,
      'Access-Control-Allow-Origin': '*',
      ...(acceptsGzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
    });
    res.end(body);
    return true;
  }

  if (path.startsWith('/__mockr/ui/') && method === 'GET') {
    const pageId = path.slice('/__mockr/ui/'.length).replace(/\/$/, '');
    const page = findUiPage(pageId);
    if (!page || page.id === '') {
      sendCorsJson(res, 404, { error: `Unknown UI page: ${pageId}` });
      return true;
    }
    sendHtml(res, renderShell(page));
    return true;
  }

  // Liveness/readiness probe for a hosted mockr — answered from the process
  // itself, never from the proxy target, so a flaky dev env upstream can't take
  // the mock server out of service. Kept ahead of every other control route so
  // it stays the cheapest thing the server can answer.
  if (path === '/__mockr/health' && (method === 'GET' || method === 'HEAD')) {
    sendCorsJson(res, 200, { ok: true });
    return true;
  }

  // Swagger UI — HTML shell that loads Swagger UI from a CDN and renders the
  // live /__mockr/openapi.json export (standalone-tool escape hatch). See CONTEXT.md.
  if (path === '/__mockr/swagger' && method === 'GET') {
    sendHtml(res, renderSwaggerPage());
    return true;
  }

  if (path !== '/__mockr' && !path.startsWith('/__mockr/')) return false;

  if (method === 'OPTIONS') {
    handleCorsOptions(res);
    return true;
  }

  // In-memory replay sessions — always available, independent of disk recorder
  const memSessionRouted = await handleMemSessionRoutes(path, method, body, res, memorySessions);
  if (memSessionRouted) return true;

  // PUT/DELETE /__mockr/endpoints/<encoded-url>/delay — runtime per-route delay
  // control. Independent of recorder per ADR-0001 (canonical HTTP wrapper for
  // `server.setEndpointDelay`). Encoded URL = encodeURIComponent of the
  // endpoint's URL string.
  if (
    path.startsWith('/__mockr/endpoints/') &&
    path.endsWith('/delay') &&
    (method === 'PUT' || method === 'DELETE')
  ) {
    const encoded = path.slice('/__mockr/endpoints/'.length, -'/delay'.length);
    let targetUrl: string;
    try {
      targetUrl = decodeURIComponent(encoded);
    } catch {
      sendCorsJson(res, 400, { error: 'Malformed endpoint URL in path' });
      return true;
    }
    const ep = endpoints.find((e) => {
      const u = typeof e.url === 'string' ? e.url : e.url.source;
      return u === targetUrl;
    });
    if (!ep) {
      sendCorsJson(res, 404, { error: `Endpoint not found: ${targetUrl}` });
      return true;
    }
    if (ep.wsRuntime) {
      sendCorsJson(res, 400, { error: "'delay' is not allowed on WS endpoints" });
      return true;
    }
    if (method === 'DELETE') {
      ep.delay = undefined;
      sendCorsJson(res, 200, { url: targetUrl, delay: null });
      return true;
    }
    const reqBody = body as { value?: unknown } | null | undefined;
    if (!reqBody || !('value' in reqBody)) {
      sendCorsJson(res, 400, { error: 'request body must be { value: number | { min, max } | null }' });
      return true;
    }
    const value = reqBody.value;
    if (value === null) {
      ep.delay = undefined;
      sendCorsJson(res, 200, { url: targetUrl, delay: null });
      return true;
    }
    const err = checkDelayValue(value);
    if (err) {
      sendCorsJson(res, 400, { error: err });
      return true;
    }
    ep.delay = value as typeof ep.delay;
    sendCorsJson(res, 200, { url: targetUrl, delay: value });
    return true;
  }

  // GET /__mockr/openapi.json — read-only OpenAPI 3.1 export of the served
  // surface (standalone-tool escape hatch). Recorder-independent. Server URL is
  // derived from the request Host so the doc points back at this mock server.
  if (path === '/__mockr/openapi.json' && method === 'GET') {
    const host = res.req?.headers?.host || 'localhost';
    const doc = generateOpenApi(endpoints, { serverUrl: `http://${host}`, recordHandles });
    sendCorsJson(res, 200, doc);
    return true;
  }

  // GET /__mockr/endpoints — the registry as JSON. Recorder-independent: the
  // UI and external tooling need the endpoint list whether or not recording
  // is switched on.
  if (path === '/__mockr/endpoints' && method === 'GET') {
    const list = endpoints.map(ep => {
      const url = typeof ep.url === 'string' ? ep.url : ep.url.source;
      return {
        url,
        method: ep.method?.toUpperCase() || 'ALL',
        verbs: endpointVerbs(ep),
        type: ep.wsRuntime ? 'ws' : ep.isData ? 'data' : ep.isHandler ? 'handler' : 'static',
        enabled: !ep.disabled,
        itemCount: ep.isData && ep.listHandle ? ep.listHandle.data.length : null,
        filePath: ep.filePath || null,
        delay: ep.delay ?? null,
        fault: ep.fault ?? null,
        group: ep.group ?? deriveGroup(url),
        hasParams: /:[A-Za-z0-9_]+/.test(url),
      };
    });
    sendCorsJson(res, 200, list);
    return true;
  }

  // POST /__mockr/endpoints/toggle — enable/disable a route at runtime.
  // Recorder-independent: it mutates the live registry only (the Routes page
  // switch), it records nothing.
  if (path === '/__mockr/endpoints/toggle' && method === 'POST') {
    const reqBody = body as { url: string; method?: string; enabled: boolean } | undefined;
    if (!reqBody?.url || reqBody.enabled === undefined) { sendCorsJson(res, 400, { error: 'url and enabled required' }); return true; }
    let found = false;
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : ep.url.source;
      if (epUrl === reqBody.url && (!reqBody.method || (ep.method || 'ALL').toUpperCase() === reqBody.method.toUpperCase())) {
        ep.disabled = !reqBody.enabled;
        found = true;
      }
    }
    if (!found) { sendCorsJson(res, 404, { error: `Endpoint not found: ${reqBody.url}` }); return true; }
    sendCorsJson(res, 200, { url: reqBody.url, enabled: reqBody.enabled });
    return true;
  }

  if (!recorder) {
    sendCorsJson(res, 400, { error: 'Recorder not enabled. Use --recorder flag or recorder config option.' });
    return true;
  }

  // POST /__mockr/record/start
  if (path === '/__mockr/record/start' && method === 'POST') {
    const reqBody = body as { name?: string; baseUrl?: string } | undefined;
    const name = reqBody?.name || `session-${Date.now()}`;
    const baseUrl = reqBody?.baseUrl || '';
    const session = await recorder.startSession(name, baseUrl);
    sendCorsJson(res, 200, { sessionId: session.id, name: session.name, baseUrl: session.baseUrl });
    return true;
  }

  // POST /__mockr/record
  if (path === '/__mockr/record' && method === 'POST') {
    const reqBody = body as any;
    if (!reqBody?.sessionId) { sendCorsJson(res, 400, { error: 'sessionId required' }); return true; }
    const entry = await recorder.record({
      sessionId: reqBody.sessionId,
      url: reqBody.url || '',
      method: reqBody.method || 'GET',
      status: reqBody.status || 200,
      contentType: reqBody.contentType || 'application/octet-stream',
      responseHeaders: reqBody.responseHeaders || {},
      body: reqBody.body || '',
      timing: reqBody.timing,
    });
    sendCorsJson(res, 200, entry);
    return true;
  }

  // POST /__mockr/record/stop
  if (path === '/__mockr/record/stop' && method === 'POST') {
    const reqBody = body as { sessionId?: string } | undefined;
    if (!reqBody?.sessionId) { sendCorsJson(res, 400, { error: 'sessionId required' }); return true; }
    const session = await recorder.stopSession(reqBody.sessionId);
    sendCorsJson(res, 200, { id: session.id, name: session.name, entryCount: session.entries.length });
    return true;
  }

  // GET /__mockr/sessions
  if (path === '/__mockr/sessions' && method === 'GET') {
    const sessions = await recorder.listSessions();
    sendCorsJson(res, 200, sessions.map(s => ({
      id: s.id, name: s.name, baseUrl: s.baseUrl,
      startedAt: s.startedAt, stoppedAt: s.stoppedAt, entryCount: s.entries.length,
    })));
    return true;
  }

  // GET/DELETE /__mockr/sessions/:id
  if (path.startsWith('/__mockr/sessions/')) {
    const sessionId = path.slice('/__mockr/sessions/'.length);
    if (method === 'GET') {
      try {
        const session = await recorder.loadSession(sessionId);
        sendCorsJson(res, 200, session);
      } catch {
        sendCorsJson(res, 404, { error: 'Session not found' });
      }
      return true;
    }
    if (method === 'DELETE') {
      await recorder.deleteSession(sessionId);
      sendCorsJson(res, 200, { deleted: true });
      return true;
    }
  }

  // POST /__mockr/map
  if (path === '/__mockr/map' && method === 'POST') {
    await handleMap(body, res, recorder, endpoints, mocksDir, serverFile, recordHandles);
    return true;
  }

  // DELETE /__mockr/endpoints
  if (path === '/__mockr/endpoints' && method === 'DELETE') {
    const reqBody = body as { url: string; method?: string } | undefined;
    if (!reqBody?.url) { sendCorsJson(res, 400, { error: 'url required' }); return true; }

    const idx = endpoints.findIndex(ep => {
      const epUrl = typeof ep.url === 'string' ? ep.url : ep.url.source;
      return epUrl === reqBody.url && (!reqBody.method || (ep.method || 'ALL').toUpperCase() === reqBody.method.toUpperCase());
    });

    if (idx === -1) { sendCorsJson(res, 404, { error: 'Endpoint not found' }); return true; }
    const removed = endpoints.splice(idx, 1)[0];

    // Delete the mock file from disk
    if (removed.filePath) {
      try {
        const { unlink } = await import('node:fs/promises');
        await unlink(removed.filePath);
        // Also delete .d.ts if it exists
        const dtsPath = removed.filePath.replace(/\.(json|txt)$/, '.d.ts');
        await unlink(dtsPath).catch(() => {});
      } catch { /* file may not exist */ }
    }

    if (serverFile) {
      try { await removeEndpointFromServerFile(serverFile, reqBody.url); }
      catch (err) { console.error('[mockr] Failed to update server file:', err); }
    }
    sendCorsJson(res, 200, { deleted: reqBody.url });
    return true;
  }

  // PATCH /__mockr/endpoints
  if (path === '/__mockr/endpoints' && method === 'PATCH') {
    const reqBody = body as { oldUrl: string; newUrl: string; method?: string } | undefined;
    if (!reqBody?.oldUrl || !reqBody?.newUrl) { sendCorsJson(res, 400, { error: 'oldUrl and newUrl required' }); return true; }

    let updated = false;
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : null;
      if (epUrl === reqBody.oldUrl && (!reqBody.method || (ep.method || 'ALL').toUpperCase() === reqBody.method.toUpperCase())) {
        ep.url = reqBody.newUrl;
        ep.matcher = createMatcher(reqBody.newUrl);
        updated = true;
        if (serverFile) {
          try { await updateUrlInServerFile(serverFile, reqBody.oldUrl, reqBody.newUrl); }
          catch (err) { console.error('[mockr] Failed to update server file:', err); }
        }
        break;
      }
    }
    if (!updated) { sendCorsJson(res, 404, { error: 'Endpoint not found' }); return true; }
    sendCorsJson(res, 200, { url: reqBody.newUrl, method: reqBody.method || 'ALL' });
    return true;
  }

  // PATCH /__mockr/endpoints/type
  if (path === '/__mockr/endpoints/type' && method === 'PATCH') {
    const reqBody = body as { url: string; type: string; method?: string } | undefined;
    if (!reqBody?.url || !reqBody?.type) { sendCorsJson(res, 400, { error: 'url and type required' }); return true; }

    let updated = false;
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : null;
      if (epUrl !== reqBody.url) continue;
      if (reqBody.method && (ep.method || 'ALL').toUpperCase() !== reqBody.method.toUpperCase()) continue;

      if (reqBody.type === 'handler' && (ep.isStatic || ep.isData)) {
        const rec = recordHandles?.get(ep);
        const snapshotBody = ep.isStatic
          ? ep.staticBody
          : ep.listHandle
            ? ep.listHandle.data
            : rec
              ? rec.data
              : ep.staticBody;
        const handlerFn: InternalEndpoint['handlerFn'] = async () => ({ status: 200, body: snapshotBody });
        recordHandles?.delete(ep);
        ep.listHandle = null;
        ep.isStatic = false;
        ep.isData = false;
        ep.isHandler = true;
        ep.handlerFn = handlerFn;
        ep.activeHandler = handlerFn;
        updated = true;
        if (serverFile) {
          try { await changeToHandlerInServerFile(serverFile, reqBody.url); }
          catch (err) { console.error('[mockr] Failed to update server file:', err); }
        }
      } else if (reqBody.type === 'static' && (ep.isHandler || ep.isData)) {
        // If converting from record-data, snapshot the live record into staticBody.
        if (ep.isData) {
          const rec = recordHandles?.get(ep);
          if (rec) ep.staticBody = rec.data;
          else if (ep.listHandle) ep.staticBody = ep.listHandle.data;
          recordHandles?.delete(ep);
          ep.listHandle = null;
        }
        ep.isHandler = false;
        ep.isData = false;
        ep.isStatic = true;
        ep.handlerFn = null;
        ep.activeHandler = null;
        ep.staticResponse = { status: 200, headers: {}, body: ep.staticBody };
        updated = true;
      } else if (reqBody.type === 'data') {
        ep.isHandler = false;
        ep.isStatic = false;
        ep.isData = true;
        ep.handlerFn = null;
        ep.activeHandler = null;
        const b = ep.staticBody;
        if (Array.isArray(b) && (!ep.listHandle || ep.listHandle.count() === 0)) {
          ep.listHandle = createListHandle(b as Record<string, unknown>[], { idKey: ep.idKey, writeJsonFile });
        }
        updated = true;
      }
      break;
    }
    if (!updated) { sendCorsJson(res, 404, { error: 'Endpoint not found or type unchanged' }); return true; }
    sendCorsJson(res, 200, { url: reqBody.url, type: reqBody.type });
    return true;
  }

  // GET /__mockr/map/endpoints
  if (path === '/__mockr/map/endpoints' && method === 'GET') {
    const mapped = endpoints
      .filter(ep => typeof ep.url === 'string' && (ep.isStatic || ep.isHandler || ep.isData))
      .map(ep => ({ url: typeof ep.url === 'string' ? ep.url : '', method: ep.method?.toUpperCase() || 'ALL', enabled: !ep.disabled }));
    sendCorsJson(res, 200, mapped);
    return true;
  }

  // Catch-all
  sendCorsJson(res, 404, { error: `Unknown recorder route: ${method} ${path}` });
  return true;
}

async function handleMemSessionRoutes(
  path: string,
  method: string,
  body: unknown,
  res: ServerResponse,
  store: MemorySessionStore,
): Promise<boolean> {
  if (!path.startsWith('/__mockr/mem-sessions')) return false;

  // POST /__mockr/mem-sessions — create
  if (path === '/__mockr/mem-sessions' && method === 'POST') {
    const reqBody = body as { name?: string } | undefined;
    const name = reqBody?.name || `session-${Date.now()}`;
    const s = store.create(name);
    sendCorsJson(res, 200, store.info(s));
    return true;
  }

  // GET /__mockr/mem-sessions — list
  if (path === '/__mockr/mem-sessions' && method === 'GET') {
    const active = store.getActive();
    sendCorsJson(res, 200, {
      sessions: store.list().map((s) => store.info(s)),
      active: active ? { id: active.session.id, name: active.session.name, mode: active.mode } : null,
    });
    return true;
  }

  // POST /__mockr/mem-sessions/deactivate
  if (path === '/__mockr/mem-sessions/deactivate' && method === 'POST') {
    store.setActive(null, 'off');
    sendCorsJson(res, 200, { active: null });
    return true;
  }

  // POST /__mockr/mem-sessions/filter — set capture filter for active session
  if (path === '/__mockr/mem-sessions/filter' && method === 'POST') {
    const reqBody = body as { filter?: Record<string, boolean> | null } | undefined;
    if (reqBody?.filter === null) {
      store.setCaptureFilter(null);
    } else if (reqBody?.filter && typeof reqBody.filter === 'object') {
      store.setCaptureFilter(reqBody.filter as Record<FilterCategory, boolean>);
    } else {
      sendCorsJson(res, 400, { error: 'filter object or null required' });
      return true;
    }
    sendCorsJson(res, 200, { filter: store.getCaptureFilter() });
    return true;
  }

  // Routes on a single session: /__mockr/mem-sessions/:id[/action]
  const rest = path.slice('/__mockr/mem-sessions/'.length);
  if (rest.length > 0) {
    const [id, action] = rest.split('/');

    if (!action) {
      if (method === 'GET') {
        const s = store.get(id);
        if (!s) { sendCorsJson(res, 404, { error: 'Session not found' }); return true; }
        sendCorsJson(res, 200, {
          ...store.info(s),
          entries: [...s.entries.entries()].map(([key, value]) => ({ key, ...value })),
        });
        return true;
      }
      if (method === 'DELETE') {
        const ok = store.delete(id);
        sendCorsJson(res, ok ? 200 : 404, ok ? { deleted: true } : { error: 'Session not found' });
        return true;
      }
    }

    if (action === 'activate' && method === 'POST') {
      const reqBody = body as { mode?: 'record' | 'replay' } | undefined;
      const mode = reqBody?.mode;
      if (mode !== 'record' && mode !== 'replay') {
        sendCorsJson(res, 400, { error: `mode must be 'record' or 'replay'` });
        return true;
      }
      try {
        store.setActive(id, mode);
        sendCorsJson(res, 200, { active: { id, mode } });
      } catch {
        sendCorsJson(res, 404, { error: 'Session not found' });
      }
      return true;
    }

    if (action === 'clear' && method === 'POST') {
      if (!store.get(id)) { sendCorsJson(res, 404, { error: 'Session not found' }); return true; }
      store.clear(id);
      sendCorsJson(res, 200, { cleared: true });
      return true;
    }

    if (action === 'entries' && method === 'DELETE') {
      const prefix = `${id}/entries/`;
      const encodedKey = rest.startsWith(prefix) ? rest.slice(prefix.length) : '';
      if (!encodedKey) { sendCorsJson(res, 400, { error: 'entry key required' }); return true; }
      const key = decodeURIComponent(encodedKey);
      const ok = store.deleteEntry(id, key);
      sendCorsJson(res, ok ? 200 : 404, ok ? { deleted: key } : { error: 'Session or entry not found' });
      return true;
    }
  }

  return false;
}

async function handleMap(
  body: unknown,
  res: ServerResponse,
  recorder: Recorder,
  endpoints: InternalEndpoint[],
  mocksDir: string,
  serverFile: string | null,
  recordHandles: Map<InternalEndpoint, RecordHandle<object>>,
) {
  const reqBody = body as {
    entries?: { url: string; method: string; status: number; contentType: string; body: string }[];
    sessionId?: string;
    entryIds?: string[];
    generateTypes?: boolean;
  } | undefined;

  type MapEntry = { url: string; method: string; status: number; contentType: string; body: string };
  const entriesToMap: MapEntry[] = [];

  if (reqBody?.entries?.length) {
    entriesToMap.push(...reqBody.entries);
  } else if (reqBody?.sessionId && reqBody?.entryIds?.length) {
    const session = await recorder.loadSession(reqBody.sessionId);
    for (const entryId of reqBody.entryIds) {
      const entry = session.entries.find(e => e.id === entryId);
      if (!entry) continue;
      const bodyContent = await readFile(resolve(recorder.sessionsDir, reqBody.sessionId, 'entries', `${entryId}.body`), 'utf-8');
      entriesToMap.push({ url: entry.url, method: entry.method, status: entry.status, contentType: entry.contentType, body: bodyContent });
    }
  } else {
    sendCorsJson(res, 400, { error: 'entries[] or sessionId+entryIds required' });
    return;
  }

  // Pre-validate every entry before any file write or endpoint mutation.
  // Atomic: either all entries map cleanly or none do.
  const emptyBodyUrls: string[] = [];
  const badJsonUrls: { url: string; reason: string }[] = [];
  for (const entry of entriesToMap) {
    if (!entry.body || entry.body.length === 0) {
      emptyBodyUrls.push(entry.url);
      continue;
    }
    if (entry.contentType.includes('json')) {
      try { JSON.parse(entry.body); }
      catch (err) {
        badJsonUrls.push({ url: entry.url, reason: (err as Error).message });
      }
    }
  }
  if (emptyBodyUrls.length > 0) {
    sendCorsJson(res, 400, { error: `Empty body — refusing to map: ${emptyBodyUrls.join(', ')}` });
    return;
  }
  if (badJsonUrls.length > 0) {
    const detail = badJsonUrls.map(b => `${b.url} (${b.reason})`).join('; ');
    sendCorsJson(res, 400, { error: `Invalid JSON body — refusing to map: ${detail}` });
    return;
  }

  const generateTypes = reqBody?.generateTypes !== false;
  const mapped: { url: string; method: string; bodyFile: string; typesFile?: string }[] = [];

  await mkdir(mocksDir, { recursive: true });

  for (const entry of entriesToMap) {
    const parsedUrl = new URL(entry.url, 'http://placeholder');
    const pathname = parsedUrl.pathname;
    const fileName = urlToFileName(pathname);
    const isJson = entry.contentType.includes('json');
    const ext = isJson ? 'json' : 'txt';
    const bodyFilePath = resolve(mocksDir, `${fileName}.${ext}`);
    const bodyFileRelative = './' + relative(process.cwd(), bodyFilePath);
    const bodyContent = entry.body;

    // Write file. JSON validity already checked in pre-validation pass — pretty-print on write.
    if (isJson) {
      await writeFile(bodyFilePath, JSON.stringify(JSON.parse(bodyContent), null, 2), 'utf-8');
    } else {
      await writeFile(bodyFilePath, bodyContent, 'utf-8');
    }

    // Generate TypeScript interface
    let typesFile: string | undefined;
    let typesAbsPath: string | undefined;
    if (generateTypes && isJson) {
      try {
        const typeName = urlToTypeName(pathname);
        const iface = generateInterface(typeName, JSON.parse(bodyContent));
        typesAbsPath = resolve(mocksDir, `${fileName}.d.ts`);
        await writeFile(typesAbsPath, iface, 'utf-8');
        typesFile = './' + relative(process.cwd(), typesAbsPath);
      } catch { /* skip */ }
    }

    // Create/update in-memory endpoint — data endpoint if array, static otherwise
    const epMethod = entry.method.toUpperCase();
    const bodyData = isJson ? JSON.parse(bodyContent) : bodyContent;
    const isArray = Array.isArray(bodyData);

    const isObject = !isArray && typeof bodyData === 'object' && bodyData !== null;

    let found = false;
    for (const ep of endpoints) {
      const epUrl = typeof ep.url === 'string' ? ep.url : null;
      if (epUrl === pathname && (!ep.method || ep.method.toUpperCase() === epMethod)) {
        if (isArray) {
          ep.listHandle = createListHandle(bodyData as Record<string, unknown>[], { idKey: ep.idKey, writeJsonFile });
          ep.isData = true;
          ep.isStatic = false;
          ep.isHandler = false;
          ep.handlerFn = null;
          ep.activeHandler = null;
          recordHandles.delete(ep);
        } else if (isObject) {
          ep.staticBody = bodyData;
          ep.staticResponse = { status: entry.status === 304 ? 200 : entry.status, headers: {}, body: bodyData };
          ep.isData = true;
          ep.isStatic = false;
          ep.isHandler = false;
          ep.listHandle = null;
          const existingRec = recordHandles.get(ep);
          if (existingRec) existingRec.replace(bodyData as object);
          else recordHandles.set(ep, createRecordHandle(bodyData as object));
        } else {
          ep.staticBody = bodyData;
          ep.staticResponse = { status: entry.status === 304 ? 200 : entry.status, headers: {}, body: bodyData };
          ep.isStatic = true;
          ep.isData = false;
          ep.isHandler = false;
          recordHandles.delete(ep);
        }
        found = true;
        break;
      }
    }

    if (!found) {
      if (isArray) {
        endpoints.push({
          url: pathname,
          method: epMethod === 'GET' ? undefined : epMethod,
          matcher: createMatcher(pathname),
          listHandle: createListHandle(bodyData as Record<string, unknown>[], { idKey: 'id', writeJsonFile }),
          staticBody: undefined,
          staticResponse: { status: 200, headers: {}, body: undefined },
          activeHandler: null,
          idKey: 'id',
          isData: true,
          isHandler: false,
          isStatic: false,
          handlerFn: null,
          schemas: null,
          disabled: false,
          filePath: bodyFilePath,
        });
      } else if (isObject) {
        const status = entry.status === 304 ? 200 : entry.status;
        const ep: InternalEndpoint = {
          url: pathname,
          method: epMethod === 'GET' ? undefined : epMethod,
          matcher: createMatcher(pathname),
          listHandle: null,
          staticBody: bodyData,
          staticResponse: { status, headers: {}, body: bodyData },
          activeHandler: null,
          idKey: 'id',
          isData: true,
          isHandler: false,
          isStatic: false,
          handlerFn: null,
          schemas: null,
          disabled: false,
          filePath: bodyFilePath,
        };
        endpoints.push(ep);
        recordHandles.set(ep, createRecordHandle(bodyData as object));
      } else {
        const status = entry.status === 304 ? 200 : entry.status;
        endpoints.push({
          url: pathname,
          method: epMethod === 'GET' ? undefined : epMethod,
          matcher: createMatcher(pathname),
          listHandle: null,
          staticBody: bodyData,
          staticResponse: { status, headers: {}, body: bodyData },
          activeHandler: null,
          idKey: 'id',
          isData: false,
          isHandler: false,
          isStatic: true,
          handlerFn: null,
          schemas: null,
          disabled: false,
          filePath: bodyFilePath,
        });
      }
    }

    // Patch server file
    if (serverFile) {
      try { await addEndpointToServerFile(serverFile, { url: pathname, method: epMethod, filePath: bodyFileRelative, typesFile: typesAbsPath, isArray }); }
      catch (err) { console.error('[mockr] Failed to patch server file:', err); }
    }

    mapped.push({ url: pathname, method: epMethod, bodyFile: bodyFileRelative, typesFile });
  }

  sendCorsJson(res, 200, { mapped });
}
