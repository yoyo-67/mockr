import { vi } from 'vitest';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ToastHost } from '../../src/ui/app/components/toast.js';

/** One stubbed control-API surface, keyed by `METHOD path` or just `path`. */
export type Routes = Record<string, unknown | ((init?: RequestInit) => unknown)>;

export interface FetchStub {
  calls: Array<{ method: string; path: string; body: unknown }>;
  restore: () => void;
}

/**
 * Replaces `fetch` with a stub answering from `routes`. Unmatched requests fail
 * loudly — a page quietly hitting an endpoint the test did not declare is a bug
 * worth failing on.
 */
export function stubFetch(routes: Routes): FetchStub {
  const calls: FetchStub['calls'] = [];
  const original = globalThis.fetch;

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });

    const route = routes[`${method} ${path}`] ?? routes[path];
    if (route === undefined) {
      throw new Error(`Unstubbed request: ${method} ${path}`);
    }
    const payload = typeof route === 'function' ? (route as (init?: RequestInit) => unknown)(init) : route;
    return new Response(JSON.stringify(payload ?? {}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export function renderPage(element: ReactElement) {
  return render(<ToastHost>{element}</ToastHost>);
}

export const endpoint = (over: Partial<Record<string, unknown>> = {}) => ({
  url: '/api/todos',
  method: 'ALL',
  verbs: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  type: 'data',
  enabled: true,
  itemCount: 2,
  filePath: null,
  delay: null,
  fault: null,
  group: 'todos',
  hasParams: false,
  ...over,
});
