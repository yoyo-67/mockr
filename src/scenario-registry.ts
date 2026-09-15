import type { EndpointDef } from './types.js';

/**
 * One site that declares request scenarios: a single URL+verb, the names its
 * verb spec listed, and the domain it belongs to. Built once at boot from the
 * config — the presets themselves are already baked into the handler by the
 * `mockGroup()` builder, so only the names travel here.
 */
export interface ScenarioSite {
  group: string;
  url: string;
  method: string;
  names: string[];
}

/** A site plus its current pin, as reported by `/__mockr/state`. */
export interface ScenarioSiteState extends ScenarioSite {
  pinned: string | null;
}

export const UNGROUPED = 'ungrouped';

/**
 * Path segments that carry no domain meaning: the API prefix, a version, and
 * the tenant-ish collections every URL in a project-scoped API starts with.
 * The first segment past these is the domain — `/api/v1/projects/:projectId/
 * broadcast/history/` is `broadcast`.
 */
const SKIPPED_SEGMENTS = new Set(['api', 'internal', 'projects', 'project']);

function isVersionSegment(segment: string): boolean {
  return /^v\d+$/.test(segment);
}

function isDynamicSegment(segment: string): boolean {
  return segment.startsWith(':') || segment.includes('*');
}

/**
 * Domain for a URL that declares no group: the first segment that names
 * something. Falls back to the first usable segment, then to `ungrouped`.
 */
export function deriveGroup(url: string): string {
  const segments = url.split('/').filter((segment) => segment.length > 0);

  for (const segment of segments) {
    if (SKIPPED_SEGMENTS.has(segment) || isVersionSegment(segment) || isDynamicSegment(segment)) {
      continue;
    }
    return segment;
  }

  return UNGROUPED;
}

/** The group an endpoint def belongs to — its declared name, else derived. */
export function groupOf(def: { url: unknown; group?: string }): string {
  if (def.group !== undefined) {
    return def.group;
  }

  return typeof def.url === 'string' ? deriveGroup(def.url) : UNGROUPED;
}

/** Key a pin is stored under. The declaring site, not the request path. */
export function siteKey(url: string, method: string): string {
  return `${method.toUpperCase()} ${url}`;
}

interface SpecWithScenarios {
  scenarioNames?: readonly string[];
}

/**
 * Every scenario-declaring site in the config, in declaration order. A def's
 * `handler` contributes one site under its own verb (`method`, default `GET`);
 * a `methods` map contributes one site per verb that declares names.
 */
export function collectScenarioSites(defs: readonly EndpointDef<any>[]): ScenarioSite[] {
  const sites: ScenarioSite[] = [];

  for (const def of defs) {
    if (typeof def.url !== 'string') {
      continue;
    }
    const group = groupOf(def as { url: unknown; group?: string });
    const add = (method: string, spec: SpecWithScenarios | null | undefined) => {
      const names = spec?.scenarioNames;
      if (!names || names.length === 0) {
        return;
      }
      sites.push({ group, url: def.url as string, method: method.toUpperCase(), names: [...names] });
    };

    if ('handler' in def && def.handler) {
      add(def.method ?? 'GET', def.handler as SpecWithScenarios);
    }
    for (const [method, spec] of Object.entries(def.methods ?? {})) {
      add(method, spec as SpecWithScenarios);
    }
  }

  return sites;
}

/** Every declared name across the config, deduped — what the global pin validates against. */
export function collectScenarioNames(sites: readonly ScenarioSite[]): string[] {
  const names: string[] = [];

  for (const site of sites) {
    for (const name of site.names) {
      if (!names.includes(name)) {
        names.push(name);
      }
    }
  }

  return names;
}

export interface ResolveSiteParams {
  url: string;
  method?: string;
}

export type ResolveSiteResult =
  | { site: ScenarioSite; error?: never }
  | { site?: never; error: string };

/**
 * Find the site a pin request addresses. The verb may be omitted when exactly
 * one verb on that URL declares scenarios; more than one is ambiguous and the
 * caller has to say which.
 */
export function resolveSite(sites: readonly ScenarioSite[], params: ResolveSiteParams): ResolveSiteResult {
  const onUrl = sites.filter((site) => site.url === params.url);

  if (onUrl.length === 0) {
    const declared = [...new Set(sites.map((site) => site.url))];
    return {
      error: `No endpoint declares scenarios at '${params.url}'. Declared at: ${declared.join(', ') || '(none)'}`,
    };
  }

  if (params.method === undefined) {
    if (onUrl.length > 1) {
      const verbs = onUrl.map((site) => site.method).join(', ');
      return { error: `Several verbs declare scenarios at '${params.url}' (${verbs}) — pass 'method'` };
    }
    return { site: onUrl[0]! };
  }

  const method = params.method.toUpperCase();
  const site = onUrl.find((candidate) => candidate.method === method);

  if (!site) {
    const verbs = onUrl.map((candidate) => candidate.method).join(', ');
    return { error: `No scenarios declared for ${method} '${params.url}'. Declared for: ${verbs}` };
  }

  return { site };
}

/**
 * Pins held per site. Many live at once — one per URL+verb — so several
 * endpoints can each serve their own scenario simultaneously. Cleared
 * wholesale by `DELETE /__mockr/request-scenario` and by `server.reset()`.
 */
export interface ScenarioPins {
  get(url: string, method: string): string | undefined;
  set(url: string, method: string, name: string): void;
  clear(url: string, method: string): void;
  clearAll(): void;
  entries(): ReadonlyMap<string, string>;
}

export function createScenarioPins(): ScenarioPins {
  const pins = new Map<string, string>();

  return {
    get: (url, method) => pins.get(siteKey(url, method)),
    set: (url, method, name) => {
      pins.set(siteKey(url, method), name);
    },
    clear: (url, method) => {
      pins.delete(siteKey(url, method));
    },
    clearAll: () => {
      pins.clear();
    },
    entries: () => pins,
  };
}

/** Sites with their current pins — the `/__mockr/state` and landing-page view. */
export function siteStates(sites: readonly ScenarioSite[], pins: ScenarioPins): ScenarioSiteState[] {
  return sites.map((site) => ({ ...site, pinned: pins.get(site.url, site.method) ?? null }));
}

/** Site states bucketed by group, groups in first-seen order. */
export function groupSites(states: readonly ScenarioSiteState[]): Array<{ group: string; sites: ScenarioSiteState[] }> {
  const byGroup = new Map<string, ScenarioSiteState[]>();

  for (const state of states) {
    const bucket = byGroup.get(state.group);
    if (bucket) {
      bucket.push(state);
    } else {
      byGroup.set(state.group, [state]);
    }
  }

  return [...byGroup].map(([group, sites]) => ({ group, sites }));
}
