/**
 * Client for the `/__mockr/*` control APIs. Every panel control goes through
 * here, so the UI holds no copy of server state: it reads, writes, re-reads.
 */

export type Delay = number | { min: number; max: number };

export interface Fault {
  rate: number;
  status?: number;
  body?: unknown;
}

export interface Endpoint {
  url: string;
  method: string;
  verbs: string[];
  type: 'data' | 'handler' | 'static' | 'ws';
  enabled: boolean;
  itemCount: number | null;
  filePath: string | null;
  delay: Delay | null;
  fault: Fault | null;
  group: string;
  hasParams: boolean;
}

export interface DelayState {
  global: Delay | null;
  endpoints: Array<{ url: string; method: string; delay: Delay | null }>;
}

export interface FaultState {
  global: Fault | null;
  endpoints: Array<{ url: string; method: string; fault: Fault | null }>;
}

export interface TargetState {
  target: string | null;
  targets: Record<string, string> | null;
  enabled: boolean;
}

export interface RequestEntry {
  id: string;
  time: number;
  method: string;
  path: string;
  query: string;
  status: number;
  durationMs: number;
  source: 'mock' | 'proxy' | 'fwd' | '404' | 'fault' | 'temp';
  endpoint: string | null;
  delayMs: number | null;
  requestBody?: unknown;
  responseBody?: unknown;
}

export interface ScenarioSite {
  group: string;
  url: string;
  method: string;
  names: string[];
  pinned: string | null;
}

export interface PanelState {
  scenarios: string[];
  activeScenario: string | null;
  requestScenario: { global: string | null; endpoints: ScenarioSite[] };
}

export interface TempScenario {
  id: string;
  name: string;
  description?: string;
  source: string;
  createdAt: string;
  enabled: boolean;
  match: { method: string; path: string };
  response: { status: number; body?: unknown; headers?: Record<string, string>; delay?: Delay };
}

export interface TempScenarioList {
  file: string | null;
  scenarios: TempScenario[];
}

export interface StoreState {
  url: string;
  kind: 'list' | 'record' | 'static' | 'partitioned' | 'none';
  data: unknown;
}

export interface OpenApiOperation {
  tags?: string[];
  parameters?: Array<{ name: string; in: string; required?: boolean; schema?: JsonSchema }>;
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
}

export interface JsonSchema {
  type?: string | string[];
  format?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  example?: unknown;
  default?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  required?: string[];
}

export interface OpenApiDoc {
  paths: Record<string, Record<string, OpenApiOperation>>;
  tags?: Array<{ name: string }>;
}

/** A control-API error carrying the server's own message. */
export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `${res.status} ${res.statusText}`;
    throw new ApiError(message);
  }
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  endpoints: () =>
    request<Endpoint[]>('/__mockr/endpoints').then((list) => list.filter((ep) => !ep.url.startsWith('/__mockr'))),

  state: () => request<PanelState>('/__mockr/state'),

  delay: () => request<DelayState>('/__mockr/delay'),
  setGlobalDelay: (value: Delay | null) =>
    request<DelayState>('/__mockr/delay', { method: 'PUT', body: JSON.stringify({ value }) }),
  setEndpointDelay: (url: string, value: Delay | null) =>
    value === null
      ? request<unknown>(`/__mockr/endpoints/${enc(url)}/delay`, { method: 'DELETE' })
      : request<unknown>(`/__mockr/endpoints/${enc(url)}/delay`, { method: 'PUT', body: JSON.stringify({ value }) }),

  fault: () => request<FaultState>('/__mockr/fault'),
  setGlobalFault: (fault: Fault | null) =>
    fault === null
      ? request<FaultState>('/__mockr/fault', { method: 'DELETE' })
      : request<FaultState>('/__mockr/fault', { method: 'PUT', body: JSON.stringify(fault) }),
  setEndpointFault: (url: string, fault: Fault | null) =>
    fault === null
      ? request<unknown>(`/__mockr/endpoints/${enc(url)}/fault`, { method: 'DELETE' })
      : request<unknown>(`/__mockr/endpoints/${enc(url)}/fault`, { method: 'PUT', body: JSON.stringify(fault) }),

  toggleEndpoint: (url: string, enabled: boolean) =>
    request<unknown>('/__mockr/endpoints/toggle', { method: 'POST', body: JSON.stringify({ url, enabled }) }),

  store: (url: string) => request<StoreState>(`/__mockr/endpoints/${enc(url)}/data`),
  saveStore: (url: string, data: unknown) =>
    request<StoreState>(`/__mockr/endpoints/${enc(url)}/data`, { method: 'PUT', body: JSON.stringify({ data }) }),

  requests: (limit = 200) => request<{ capacity: number; entries: RequestEntry[] }>(`/__mockr/requests?limit=${limit}`),
  clearRequests: () => request<unknown>('/__mockr/requests', { method: 'DELETE' }),

  target: () => request<TargetState>('/__mockr/target'),
  setTarget: (target: string | null) =>
    request<TargetState>('/__mockr/target', { method: 'PUT', body: JSON.stringify({ target }) }),

  reset: () => request<unknown>('/__mockr/reset', { method: 'POST' }),

  openApi: () => request<OpenApiDoc>('/__mockr/openapi.json'),

  scenario: (name: string) => request<unknown>('/__mockr/scenario', { method: 'POST', body: JSON.stringify({ name }) }),
  pinScenario: (payload: { url?: string; method?: string; name: string | null }) =>
    request<unknown>('/__mockr/request-scenario', { method: 'POST', body: JSON.stringify(payload) }),
  clearPins: () => request<unknown>('/__mockr/request-scenario', { method: 'DELETE' }),

  tempScenarios: () => request<TempScenarioList>('/__mockr/temp-scenarios'),
  setTempScenarioEnabled: (id: string, enabled: boolean) =>
    request<TempScenario>(`/__mockr/temp-scenarios/${enc(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  deleteTempScenario: (id: string) => request<unknown>(`/__mockr/temp-scenarios/${enc(id)}`, { method: 'DELETE' }),
  clearTempScenarios: () => request<unknown>('/__mockr/temp-scenarios', { method: 'DELETE' }),
};

/** '250' or '100-400' → a delay the control API accepts. Throws on nonsense. */
export function parseDelayInput(text: string): Delay | null {
  const raw = text.trim();
  if (raw === '') return null;
  const range = raw.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  if (/^\d+$/.test(raw)) return Number(raw);
  throw new Error('Delay must be "250" or "100-400"');
}

export function formatDelay(delay: Delay | null | undefined): string {
  if (delay === null || delay === undefined) return '—';
  return typeof delay === 'number' ? `${delay}ms` : `${delay.min}–${delay.max}ms`;
}

export function delayToInput(delay: Delay | null | undefined): string {
  if (delay === null || delay === undefined) return '';
  return typeof delay === 'number' ? String(delay) : `${delay.min}-${delay.max}`;
}

export function formatFault(fault: Fault | null | undefined): string {
  if (!fault) return 'off';
  return `${Math.round(fault.rate * 100)}% → ${fault.status ?? 500}`;
}

/** Pretty-print anything the panel shows in a code block. */
export function pretty(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
