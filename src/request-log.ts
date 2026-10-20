/**
 * In-memory ring buffer of served requests, powering the `/__mockr/requests`
 * inspector and its SSE stream. Control routes (`/__mockr/*`) are never logged
 * — the inspector polling itself must not show up in its own feed.
 *
 * Entries are drafted when the request arrives and sealed on response finish,
 * so a request that short-circuits (fault, middleware, proxy) is logged the
 * same way a dispatched one is.
 */

export type RequestSource = 'mock' | 'proxy' | 'fwd' | '404' | 'fault' | 'temp';

export interface RequestLogEntry {
  id: string;
  /** Epoch ms the request arrived. */
  time: number;
  method: string;
  path: string;
  /** Raw query string without `?`, empty when there was none. */
  query: string;
  status: number;
  durationMs: number;
  source: RequestSource;
  /** URL pattern of the endpoint that served it, or null when none matched. */
  endpoint: string | null;
  /** Delay mockr injected, in ms, or null when it added none. */
  delayMs: number | null;
  requestBody?: unknown;
  responseBody?: unknown;
}

/** Draft entry, mutated while the request is in flight. */
export type RequestLogDraft = RequestLogEntry & { startedAt: number };

export interface RequestLog {
  begin(init: { method: string; path: string; query: string; requestBody?: unknown }): RequestLogDraft;
  finish(draft: RequestLogDraft, status: number): void;
  /** Newest first. */
  entries(limit?: number): RequestLogEntry[];
  clear(): void;
  /** Live feed; returns an unsubscribe function. */
  subscribe(listener: (entry: RequestLogEntry) => void): () => void;
  readonly capacity: number;
}

/** Bodies are kept for the inspector, but never unbounded. */
const MAX_BODY_CHARS = 8_000;

function capBody(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return '[unserializable]';
  }
  if (text === undefined) return undefined;
  if (text.length <= MAX_BODY_CHARS) return value;
  return { truncated: true, preview: text.slice(0, MAX_BODY_CHARS) };
}

let counter = 0;

export function createRequestLog(opts: { capacity?: number } = {}): RequestLog {
  const capacity = opts.capacity ?? 200;
  const buffer: RequestLogEntry[] = [];
  const listeners = new Set<(entry: RequestLogEntry) => void>();

  return {
    capacity,

    begin(init) {
      return {
        id: `req-${Date.now().toString(36)}-${(counter++).toString(36)}`,
        time: Date.now(),
        startedAt: performance.now(),
        method: init.method,
        path: init.path,
        query: init.query,
        status: 0,
        durationMs: 0,
        source: '404',
        endpoint: null,
        delayMs: null,
        requestBody: capBody(init.requestBody),
      };
    },

    finish(draft, status) {
      const { startedAt, ...rest } = draft;
      const entry: RequestLogEntry = {
        ...rest,
        status,
        durationMs: Math.round(performance.now() - startedAt),
        responseBody: capBody(draft.responseBody),
      };
      buffer.push(entry);
      if (buffer.length > capacity) buffer.splice(0, buffer.length - capacity);
      for (const listener of listeners) {
        try { listener(entry); } catch { /* a broken subscriber never breaks a request */ }
      }
    },

    entries(limit) {
      const newestFirst = [...buffer].reverse();
      return limit === undefined ? newestFirst : newestFirst.slice(0, Math.max(0, limit));
    },

    clear() {
      buffer.length = 0;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
