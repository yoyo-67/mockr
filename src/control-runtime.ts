import type { IncomingMessage, ServerResponse } from 'node:http';
import type { InternalEndpoint } from './control-routes.js';
import type { RecordHandle } from './record-handle.js';
import type { EndpointDelay, FaultConfig } from './types.js';
import type { RequestLog } from './request-log.js';
import { sendCorsJson } from './http-utils.js';
import { checkDelayValue, checkFaultValue } from './config-validator.js';

/**
 * Runtime control surface — the HTTP twin of the knobs a test drives through
 * `server.*`. Everything here mutates live server state rather than the config
 * on disk: global/per-endpoint delay and fault injection, the request log (and
 * its SSE stream), the proxy target, a full reset, and direct read/write of an
 * endpoint's store.
 *
 * Kept out of `control-routes.ts` because these routes need the server's own
 * mutable closure state, which is handed in as `RuntimeControlDeps`.
 */

export interface RuntimeControlDeps {
  endpoints: InternalEndpoint[];
  recordHandles: Map<InternalEndpoint, RecordHandle<object>>;
  requestLog: RequestLog;
  getGlobalDelay(): EndpointDelay | undefined;
  setGlobalDelay(value: EndpointDelay | undefined): void;
  getGlobalFault(): FaultConfig | null;
  setGlobalFault(value: FaultConfig | null): void;
  getProxyTarget(): string | null;
  /** `null` clears the target; a name resolves against the configured `proxy.targets`. */
  setProxyTarget(nameOrUrl: string | null): void;
  getProxyTargets(): Record<string, string> | null;
  isProxyEnabled(): boolean;
  reset(): void;
}

const ENDPOINT_PREFIX = '/__mockr/endpoints/';

function endpointUrlOf(ep: InternalEndpoint): string {
  return typeof ep.url === 'string' ? ep.url : ep.url.source;
}

/** `/__mockr/endpoints/<encoded url>/<action>` → `{ url, action }`, or null. */
function parseEndpointPath(path: string): { url: string; action: string } | null {
  if (!path.startsWith(ENDPOINT_PREFIX)) return null;
  const rest = path.slice(ENDPOINT_PREFIX.length);
  const slash = rest.lastIndexOf('/');
  if (slash <= 0) return null;
  try {
    return { url: decodeURIComponent(rest.slice(0, slash)), action: rest.slice(slash + 1) };
  } catch {
    return null;
  }
}

/** Store kind as the UI needs to render (and validate writes for) it. */
function storeKind(ep: InternalEndpoint, recordHandles: RuntimeControlDeps['recordHandles']): 'list' | 'record' | 'static' | 'partitioned' | 'none' {
  if (ep.partitions && ep.partitions.size > 0) return 'partitioned';
  if (ep.listHandle) return 'list';
  if (recordHandles.has(ep)) return 'record';
  if (ep.isStatic) return 'static';
  return 'none';
}

function storeData(ep: InternalEndpoint, deps: RuntimeControlDeps): unknown {
  const kind = storeKind(ep, deps.recordHandles);
  if (kind === 'list') return ep.listHandle!.data;
  if (kind === 'record') return deps.recordHandles.get(ep)!.data;
  if (kind === 'static') return ep.staticBody;
  if (kind === 'partitioned') {
    return [...ep.partitions!.entries()].map(([key, part]) => ({
      partition: key,
      data: part.listHandle ? part.listHandle.data : part.recordHandle ? part.recordHandle.data : null,
    }));
  }
  return null;
}

function normalizeFault(value: unknown): FaultConfig {
  const fault = value as FaultConfig;
  return { rate: fault.rate, status: fault.status ?? 500, ...(fault.body !== undefined ? { body: fault.body } : {}) };
}

/** Server-Sent Events feed of the request log. */
function streamRequests(res: ServerResponse, req: IncomingMessage, requestLog: RequestLog): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
  res.write(': connected\n\n');

  const unsubscribe = requestLog.subscribe((entry) => {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  });
  // Keeps proxies and browsers from closing an idle stream.
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
  heartbeat.unref?.();

  const close = () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  };
  req.on('close', close);
  req.on('aborted', close);
}

/**
 * Handles the runtime-control routes. Returns true when the route was served.
 */
export function handleRuntimeControl(
  path: string,
  method: string,
  body: unknown,
  req: IncomingMessage,
  res: ServerResponse,
  deps: RuntimeControlDeps,
): boolean {
  // ---- delay -------------------------------------------------------------
  if (path === '/__mockr/delay') {
    if (method === 'GET') {
      sendCorsJson(res, 200, {
        global: deps.getGlobalDelay() ?? null,
        endpoints: deps.endpoints
          .filter((ep) => !ep.wsRuntime)
          .map((ep) => ({ url: endpointUrlOf(ep), method: ep.method?.toUpperCase() || 'ALL', delay: ep.delay ?? null })),
      });
      return true;
    }
    if (method === 'PUT') {
      const reqBody = body as { value?: unknown } | null | undefined;
      if (!reqBody || !('value' in reqBody)) {
        sendCorsJson(res, 400, { error: 'request body must be { value: number | { min, max } | null }' });
        return true;
      }
      if (reqBody.value === null) {
        deps.setGlobalDelay(undefined);
        sendCorsJson(res, 200, { global: null });
        return true;
      }
      const err = checkDelayValue(reqBody.value);
      if (err) { sendCorsJson(res, 400, { error: err }); return true; }
      deps.setGlobalDelay(reqBody.value as EndpointDelay);
      sendCorsJson(res, 200, { global: reqBody.value });
      return true;
    }
    if (method === 'DELETE') {
      deps.setGlobalDelay(undefined);
      sendCorsJson(res, 200, { global: null });
      return true;
    }
  }

  // ---- fault injection ---------------------------------------------------
  if (path === '/__mockr/fault') {
    if (method === 'GET') {
      sendCorsJson(res, 200, {
        global: deps.getGlobalFault(),
        endpoints: deps.endpoints
          .filter((ep) => !ep.wsRuntime)
          .map((ep) => ({ url: endpointUrlOf(ep), method: ep.method?.toUpperCase() || 'ALL', fault: ep.fault ?? null })),
      });
      return true;
    }
    if (method === 'PUT') {
      const err = checkFaultValue(body);
      if (err) { sendCorsJson(res, 400, { error: err }); return true; }
      const fault = normalizeFault(body);
      deps.setGlobalFault(fault);
      sendCorsJson(res, 200, { global: fault });
      return true;
    }
    if (method === 'DELETE') {
      deps.setGlobalFault(null);
      sendCorsJson(res, 200, { global: null });
      return true;
    }
  }

  // ---- request log -------------------------------------------------------
  if (path === '/__mockr/requests/stream' && method === 'GET') {
    streamRequests(res, req, deps.requestLog);
    return true;
  }

  if (path === '/__mockr/requests') {
    if (method === 'GET') {
      const rawLimit = new URL(req.url || '/', 'http://localhost').searchParams.get('limit');
      const limit = rawLimit === null ? undefined : Number.parseInt(rawLimit, 10);
      sendCorsJson(res, 200, {
        capacity: deps.requestLog.capacity,
        entries: deps.requestLog.entries(Number.isFinite(limit as number) ? (limit as number) : undefined),
      });
      return true;
    }
    if (method === 'DELETE') {
      deps.requestLog.clear();
      sendCorsJson(res, 200, { cleared: true });
      return true;
    }
  }

  // ---- reset -------------------------------------------------------------
  if (path === '/__mockr/reset' && method === 'POST') {
    deps.reset();
    sendCorsJson(res, 200, { reset: true });
    return true;
  }

  // ---- proxy target ------------------------------------------------------
  if (path === '/__mockr/target') {
    if (method === 'GET') {
      sendCorsJson(res, 200, {
        target: deps.getProxyTarget() ?? null,
        targets: deps.getProxyTargets(),
        enabled: deps.isProxyEnabled(),
        // Which runtime answered. The same panel is served by the node server
        // and by the service worker, and what happens to an unmocked request
        // differs between them.
        runtime: 'server',
      });
      return true;
    }
    if (method === 'PUT') {
      const reqBody = body as { target?: unknown } | null | undefined;
      if (!reqBody || !('target' in reqBody)) {
        sendCorsJson(res, 400, { error: 'request body must be { target: string | null }' });
        return true;
      }
      const target = reqBody.target;
      if (target !== null && typeof target !== 'string') {
        sendCorsJson(res, 400, { error: 'target must be a string or null' });
        return true;
      }
      deps.setProxyTarget(target);
      sendCorsJson(res, 200, { target: deps.getProxyTarget() ?? null, enabled: deps.isProxyEnabled() });
      return true;
    }
  }

  // ---- per-endpoint routes ----------------------------------------------
  const parsed = parseEndpointPath(path);
  if (!parsed) return false;
  if (parsed.action !== 'fault' && parsed.action !== 'data') return false;

  const ep = deps.endpoints.find((e) => endpointUrlOf(e) === parsed.url);
  if (!ep) {
    sendCorsJson(res, 404, { error: `Endpoint not found: ${parsed.url}` });
    return true;
  }

  if (parsed.action === 'fault') {
    if (method === 'GET') {
      sendCorsJson(res, 200, { url: parsed.url, fault: ep.fault ?? null });
      return true;
    }
    if (method === 'PUT') {
      const err = checkFaultValue(body);
      if (err) { sendCorsJson(res, 400, { error: err }); return true; }
      ep.fault = normalizeFault(body);
      sendCorsJson(res, 200, { url: parsed.url, fault: ep.fault });
      return true;
    }
    if (method === 'DELETE') {
      ep.fault = undefined;
      sendCorsJson(res, 200, { url: parsed.url, fault: null });
      return true;
    }
    return false;
  }

  // parsed.action === 'data'
  const kind = storeKind(ep, deps.recordHandles);
  if (method === 'GET') {
    sendCorsJson(res, 200, { url: parsed.url, kind, data: storeData(ep, deps) });
    return true;
  }
  if (method === 'PUT') {
    const reqBody = body as { data?: unknown } | null | undefined;
    if (!reqBody || !('data' in reqBody)) {
      sendCorsJson(res, 400, { error: 'request body must be { data: <new store contents> }' });
      return true;
    }
    const data = reqBody.data;
    if (kind === 'partitioned') {
      sendCorsJson(res, 400, { error: 'Cannot write a partitioned store over HTTP — it holds one store per resolved path param set' });
      return true;
    }
    if (kind === 'list') {
      if (!Array.isArray(data)) {
        sendCorsJson(res, 400, { error: 'data must be an array for a list endpoint' });
        return true;
      }
      ep.listHandle!.replaceData(data as Record<string, unknown>[]);
      ep.hydrated = true;
      sendCorsJson(res, 200, { url: parsed.url, kind, data: storeData(ep, deps) });
      return true;
    }
    if (kind === 'record') {
      if (Array.isArray(data) || typeof data !== 'object' || data === null) {
        sendCorsJson(res, 400, { error: 'data must be an object for a record endpoint' });
        return true;
      }
      deps.recordHandles.get(ep)!.replace(data as object);
      ep.staticBody = data;
      ep.hydrated = true;
      sendCorsJson(res, 200, { url: parsed.url, kind, data: storeData(ep, deps) });
      return true;
    }
    // static (or not-yet-shaped) endpoint — the body is the response verbatim
    ep.staticBody = data;
    ep.staticResponse = { status: ep.staticResponse?.status ?? 200, headers: ep.staticResponse?.headers ?? {}, body: data };
    sendCorsJson(res, 200, { url: parsed.url, kind, data });
    return true;
  }

  return false;
}
