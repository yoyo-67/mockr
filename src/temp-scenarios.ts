import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { EndpointDelay } from './types.js';
import { createMatcher, type MatchFn } from './router.js';
import { checkDelayValue } from './config-validator.js';
import { sendCorsJson } from './http-utils.js';

export interface TempScenarioMatch {
  method: string;
  path: string;
}

export interface TempScenarioResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  delay?: EndpointDelay;
}

export interface TempScenario {
  id: string;
  name: string;
  description?: string;
  source: string;
  createdAt: string;
  enabled: boolean;
  match: TempScenarioMatch;
  response: TempScenarioResponse;
}

export const DEFAULT_TEMP_SCENARIOS_DIR = '.mockr';
export const DEFAULT_TEMP_SCENARIOS_FILE = join(DEFAULT_TEMP_SCENARIOS_DIR, 'temp-scenarios.json');

const TEMP_SCENARIO_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const CREATE_KEYS = ['name', 'description', 'source', 'enabled', 'match', 'response'];
const MATCH_KEYS = ['method', 'path'];
const RESPONSE_KEYS = ['status', 'body', 'headers', 'delay'];

type Checked<T> = { value: T; error?: never } | { value?: never; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unknownKey(obj: Record<string, unknown>, allowed: string[], where: string): string | null {
  const extra = Object.keys(obj).find((key) => !allowed.includes(key));
  return extra === undefined ? null : `unknown key '${extra}' in ${where} (allowed: ${allowed.join(', ')})`;
}

function checkMatch(value: unknown): Checked<TempScenarioMatch> {
  if (!isPlainObject(value)) return { error: "'match' must be an object { method, path }" };
  const extra = unknownKey(value, MATCH_KEYS, "'match'");
  if (extra) return { error: extra };
  const method = value.method === undefined ? 'GET' : value.method;
  if (typeof method !== 'string' || !TEMP_SCENARIO_VERBS.includes(method.toUpperCase())) {
    return { error: `'match.method' must be one of ${TEMP_SCENARIO_VERBS.join(', ')}` };
  }
  const path = value.path;
  if (typeof path !== 'string' || !path.startsWith('/')) {
    return { error: "'match.path' must be a string starting with '/'" };
  }
  if (path === '/__mockr' || path.startsWith('/__mockr/')) {
    return { error: "'match.path' cannot target the /__mockr control routes" };
  }
  try {
    createMatcher(path);
  } catch (err) {
    return { error: `'match.path' is not a valid route pattern: ${(err as Error).message}` };
  }
  return { value: { method: method.toUpperCase(), path } };
}

function checkResponse(value: unknown): Checked<TempScenarioResponse> {
  if (value === undefined) return { value: { status: 200 } };
  if (!isPlainObject(value)) return { error: "'response' must be an object { status, body, headers?, delay? }" };
  const extra = unknownKey(value, RESPONSE_KEYS, "'response'");
  if (extra) return { error: extra };
  const status = value.status === undefined ? 200 : value.status;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
    return { error: "'response.status' must be an integer between 100 and 599" };
  }
  const response: TempScenarioResponse = { status };
  if (value.body !== undefined) response.body = value.body;
  if (value.headers !== undefined) {
    if (!isPlainObject(value.headers) || Object.values(value.headers).some((v) => typeof v !== 'string')) {
      return { error: "'response.headers' must be an object of string values" };
    }
    response.headers = value.headers as Record<string, string>;
  }
  if (value.delay !== undefined) {
    const delayError = checkDelayValue(value.delay);
    if (delayError) return { error: `response.${delayError}` };
    response.delay = value.delay as EndpointDelay;
  }
  return { value: response };
}

type TempScenarioFields = Omit<TempScenario, 'id' | 'createdAt'>;

function checkFields(input: Record<string, unknown>, base: TempScenarioFields | null): Checked<TempScenarioFields> {
  const extra = unknownKey(input, CREATE_KEYS, 'temp scenario');
  if (extra) return { error: extra };

  const name = input.name ?? base?.name;
  if (typeof name !== 'string' || name.trim() === '') return { error: "'name' must be a non-empty string" };

  const description = input.description === undefined ? base?.description : input.description;
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return { error: "'description' must be a string" };
  }

  const source = input.source ?? base?.source ?? 'api';
  if (typeof source !== 'string' || source.trim() === '') return { error: "'source' must be a non-empty string" };

  const enabled = input.enabled ?? base?.enabled ?? true;
  if (typeof enabled !== 'boolean') return { error: "'enabled' must be a boolean" };

  if (input.match === undefined && !base) return { error: "'match' is required: { method, path }" };
  const match = input.match === undefined ? { value: base!.match } : checkMatch(input.match);
  if (match.error !== undefined) return { error: match.error };

  const response = input.response === undefined && base ? { value: base.response } : checkResponse(input.response);
  if (response.error !== undefined) return { error: response.error };

  return {
    value: {
      name,
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      source,
      enabled,
      match: match.value,
      response: response.value,
    },
  };
}

export interface TempScenarioStore {
  readonly file: string | null;
  list(): TempScenario[];
  get(id: string): TempScenario | undefined;
  create(input: unknown): Promise<Checked<TempScenario>>;
  update(id: string, patch: unknown): Promise<Checked<TempScenario> | null>;
  remove(id: string): Promise<boolean>;
  clear(): Promise<void>;
  find(method: string, path: string): TempScenario | undefined;
}

export async function createTempScenarioStore(file: string | null): Promise<TempScenarioStore> {
  const absFile = file === null ? null : resolve(file);
  const defaultFile = resolve(DEFAULT_TEMP_SCENARIOS_FILE);
  const scenarios: TempScenario[] = [];
  const matchers = new Map<string, MatchFn>();
  let writing: Promise<void> = Promise.resolve();

  if (absFile) {
    let raw: string | null = null;
    try {
      raw = await readFile(absFile, 'utf-8');
    } catch {
      raw = null;
    }
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as { scenarios?: unknown };
        for (const entry of Array.isArray(parsed.scenarios) ? parsed.scenarios : []) {
          if (!isPlainObject(entry) || typeof entry.id !== 'string' || typeof entry.createdAt !== 'string') continue;
          const { id, createdAt, ...rest } = entry;
          const checked = checkFields(rest, null);
          if (checked.error !== undefined) {
            console.warn(`mockr: skipping temp scenario ${id} in ${absFile} — ${checked.error}`);
            continue;
          }
          scenarios.push({ id, createdAt, ...checked.value });
          matchers.set(id, createMatcher(checked.value.match.path));
        }
      } catch (err) {
        console.warn(`mockr: could not read temp scenarios from ${absFile} — ${(err as Error).message}`);
      }
    }
  }

  async function writeNow(): Promise<void> {
    if (!absFile) return;
    const dir = dirname(absFile);
    await mkdir(dir, { recursive: true });
    if (absFile === defaultFile) {
      await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {});
    }
    const tmp = `${absFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ scenarios }, null, 2) + '\n', 'utf-8');
    await rename(tmp, absFile);
  }

  function persist(): Promise<void> {
    writing = writing.then(writeNow, writeNow);
    return writing;
  }

  return {
    file: absFile,
    list: () => scenarios.map((scenario) => ({ ...scenario })),
    get: (id) => scenarios.find((scenario) => scenario.id === id),

    async create(input) {
      if (!isPlainObject(input)) return { error: 'request body must be an object { name, match, response }' };
      const checked = checkFields(input, null);
      if (checked.error !== undefined) return { error: checked.error };
      const scenario: TempScenario = { id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), ...checked.value };
      scenarios.push(scenario);
      matchers.set(scenario.id, createMatcher(scenario.match.path));
      await persist();
      return { value: scenario };
    },

    async update(id, patch) {
      const index = scenarios.findIndex((scenario) => scenario.id === id);
      if (index === -1) return null;
      if (!isPlainObject(patch)) return { error: 'request body must be an object' };
      const current = scenarios[index]!;
      const { id: _id, createdAt: _createdAt, ...fields } = current;
      const checked = checkFields(patch, fields);
      if (checked.error !== undefined) return { error: checked.error };
      const updated: TempScenario = { id: current.id, createdAt: current.createdAt, ...checked.value };
      scenarios[index] = updated;
      matchers.set(id, createMatcher(updated.match.path));
      await persist();
      return { value: updated };
    },

    async remove(id) {
      const index = scenarios.findIndex((scenario) => scenario.id === id);
      if (index === -1) return false;
      scenarios.splice(index, 1);
      matchers.delete(id);
      await persist();
      return true;
    },

    async clear() {
      scenarios.length = 0;
      matchers.clear();
      await persist();
    },

    find(method, path) {
      for (let i = scenarios.length - 1; i >= 0; i--) {
        const scenario = scenarios[i]!;
        if (!scenario.enabled || scenario.match.method !== method) continue;
        if (matchers.get(scenario.id)?.(path)) return scenario;
      }
      return undefined;
    },
  };
}

const TEMP_PREFIX = '/__mockr/temp-scenarios';

export async function handleTempScenarioRoutes(
  path: string,
  method: string,
  body: unknown,
  res: ServerResponse,
  store: TempScenarioStore,
): Promise<boolean> {
  if (path !== TEMP_PREFIX && !path.startsWith(`${TEMP_PREFIX}/`)) return false;
  if (method === 'OPTIONS') return false;

  if (path === TEMP_PREFIX || path === `${TEMP_PREFIX}/`) {
    if (method === 'GET') {
      sendCorsJson(res, 200, { file: store.file, scenarios: store.list() });
      return true;
    }
    if (method === 'POST') {
      const created = await store.create(body);
      if (created.error !== undefined) sendCorsJson(res, 400, { error: created.error });
      else sendCorsJson(res, 201, created.value);
      return true;
    }
    if (method === 'DELETE') {
      await store.clear();
      sendCorsJson(res, 200, { cleared: true });
      return true;
    }
    sendCorsJson(res, 405, { error: `${method} not allowed on ${TEMP_PREFIX}` });
    return true;
  }

  const id = decodeURIComponent(path.slice(TEMP_PREFIX.length + 1).replace(/\/$/, ''));

  if (method === 'GET') {
    const scenario = store.get(id);
    if (scenario) sendCorsJson(res, 200, scenario);
    else sendCorsJson(res, 404, { error: `Temp scenario not found: ${id}` });
    return true;
  }
  if (method === 'PATCH') {
    const updated = await store.update(id, body);
    if (updated === null) sendCorsJson(res, 404, { error: `Temp scenario not found: ${id}` });
    else if (updated.error !== undefined) sendCorsJson(res, 400, { error: updated.error });
    else sendCorsJson(res, 200, updated.value);
    return true;
  }
  if (method === 'DELETE') {
    const removed = await store.remove(id);
    if (removed) sendCorsJson(res, 200, { deleted: id });
    else sendCorsJson(res, 404, { error: `Temp scenario not found: ${id}` });
    return true;
  }
  sendCorsJson(res, 405, { error: `${method} not allowed on ${TEMP_PREFIX}/${id}` });
  return true;
}
