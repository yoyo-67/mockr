import { describe, it, expect, afterEach } from 'vitest';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';

type Endpoints = { '/api/users': { id: number; picked: string | null }[] };

const NAMES = ['empty', 'down', 'slow'] as const;

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  while (open.length) {
    const s = open.pop()!;
    try { await s.close(); } catch { /* already closed */ }
  }
});

// Declaring names only: one handler branches on whatever mockr picked.
async function serve() {
  const defs = mockGroup<Endpoints>()
    .data('/api/users', [])
    .get('/api/users', {
      scenarios: NAMES,
      fn: (req) => [{ id: 1, picked: req.scenario ?? null }],
    })
    .done();
  const server = await mockr({ endpoints: defs as never });
  open.push(server);
  return server;
}

const picked = async (url: string, path = '/api/users', init?: RequestInit) => {
  const [row] = (await (await fetch(`${url}${path}`, init)).json()) as { picked: string | null }[];
  return row.picked;
};

const pin = (url: string, name: string | null) =>
  fetch(`${url}/__mockr/request-scenario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

interface SiteState { group: string; url: string; method: string; names: string[]; pinned: string | null }
interface PanelState { scenarios: string[]; activeScenario: string | null; requestScenario: { global: string | null; endpoints: SiteState[] } }
/** What the control panel renders the scenarios page from. */
const panelState = async (url: string): Promise<PanelState> =>
  (await (await fetch(`${url}/__mockr/state`)).json()) as PanelState;

describe('scenarios declared as a name list', () => {
  it('reports the declared names in the panel state', async () => {
    const server = await serve();
    const state = await panelState(server.url);
    const names = state.requestScenario.endpoints.flatMap((site) => site.names);
    for (const name of NAMES) expect(names).toContain(name);
  });

  it('leaves req.scenario undefined when the request selects none', async () => {
    const server = await serve();
    expect(await picked(server.url)).toBe(null);
  });

  it('exposes the header selection on req.scenario', async () => {
    const server = await serve();
    expect(await picked(server.url, '/api/users', { headers: { 'x-mockr-scenario': 'down' } })).toBe('down');
  });

  it('exposes the query selection on req.scenario', async () => {
    const server = await serve();
    expect(await picked(server.url, '/api/users?_scenario=slow')).toBe('slow');
  });

  it('exposes the pinned name on req.scenario', async () => {
    const server = await serve();
    await pin(server.url, 'empty');
    expect(await picked(server.url)).toBe('empty');

    await pin(server.url, null);
    expect(await picked(server.url)).toBe(null);
  });

  it('lets an explicit header override the pin', async () => {
    const server = await serve();
    await pin(server.url, 'empty');
    expect(await picked(server.url, '/api/users', { headers: { 'x-mockr-scenario': 'down' } })).toBe('down');
  });

  it('accepts a pin for a name declared only as a list entry', async () => {
    const server = await serve();
    const res = await pin(server.url, 'slow');
    expect(res.status).toBe(200);
    expect((await pin(server.url, 'nope')).status).toBe(400);
  });
});

describe('req.scenario alongside the preset form', () => {
  it('reports the selected name to a preset handler too', async () => {
    const defs = mockGroup<Endpoints>()
      .data('/api/users', [])
      .get('/api/users', {
        fn: () => [{ id: 0, picked: 'fn' }],
        scenarios: { tagged: (req) => [{ id: 1, picked: req.scenario ?? null }] },
      })
      .done();
    const server = await mockr({ endpoints: defs as never });
    open.push(server);

    expect(await picked(server.url)).toBe('fn');
    expect(await picked(server.url, '/api/users?_scenario=tagged')).toBe('tagged');
  });
});
