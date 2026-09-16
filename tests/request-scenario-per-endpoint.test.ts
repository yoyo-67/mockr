import { describe, it, expect, afterEach } from 'vitest';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';

type Endpoints = {
  '/api/v1/projects/:projectId/broadcast/history/': { broadcasts: string[] };
  '/api/v1/chat/messages/': { messages: string[] };
  '/api/v1/chat/typing/': { typing: boolean };
};

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  while (open.length) {
    const server = open.pop()!;
    try { await server.close(); } catch { /* already closed */ }
  }
});

function broadcastGroup() {
  return mockGroup<Endpoints>({ name: 'broadcast' })
    .get('/api/v1/projects/:projectId/broadcast/history/', {
      scenarios: { empty: { broadcasts: [] } },
      fn: () => ({ broadcasts: ['sent'] }),
    })
    .done();
}

function chatGroup() {
  return mockGroup<Endpoints>()
    .get('/api/v1/chat/messages/', {
      // Same name as broadcast's — scoped to this site, so no prefix needed.
      scenarios: { empty: { messages: [] }, down: (_req, ctx) => ctx.error(503, 'chat down') },
      fn: () => ({ messages: ['hi'] }),
    })
    .post('/api/v1/chat/typing/', {
      scenarios: { slow: { typing: false } },
      fn: () => ({ typing: true }),
    })
    .done();
}

async function serve() {
  const server = await mockr<Endpoints>({ endpoints: [...broadcastGroup(), ...chatGroup()] });
  open.push(server);
  return server;
}

interface PinBody {
  url?: string;
  method?: string;
  name?: string | null;
}

function pin(serverUrl: string, body: PinBody) {
  return fetch(`${serverUrl}/__mockr/request-scenario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const HISTORY_URL = '/api/v1/projects/:projectId/broadcast/history/';
const HISTORY_PATH = '/api/v1/projects/p1/broadcast/history/';

async function getJson(url: string, init?: RequestInit) {
  return (await fetch(url, init)).json();
}

describe('per-endpoint request-scenario pins', () => {
  it('pins one endpoint and leaves every other endpoint alone', async () => {
    const server = await serve();

    const res = await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: HISTORY_URL, method: 'GET', requestScenario: 'empty' });

    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: [] });
    expect(await getJson(`${server.url}/api/v1/chat/messages/`)).toEqual({ messages: ['hi'] });
  });

  it('holds pins on several endpoints at once', async () => {
    const server = await serve();
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });
    await pin(server.url, { url: '/api/v1/chat/messages/', method: 'GET', name: 'down' });

    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: [] });
    expect((await fetch(`${server.url}/api/v1/chat/messages/`)).status).toBe(503);
  });

  it('scopes names to their own site, so the same name means different things', async () => {
    const server = await serve();
    await pin(server.url, { url: '/api/v1/chat/messages/', method: 'GET', name: 'empty' });

    expect(await getJson(`${server.url}/api/v1/chat/messages/`)).toEqual({ messages: [] });
    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: ['sent'] });
  });

  it('clears a single pin with name: null', async () => {
    const server = await serve();
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: null });

    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: ['sent'] });
  });

  it('infers the verb when only one verb on the url declares scenarios', async () => {
    const server = await serve();
    const res = await pin(server.url, { url: HISTORY_URL, name: 'empty' });

    expect(res.status).toBe(200);
    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: [] });
  });

  it('lets an explicit request selector override the endpoint pin', async () => {
    const server = await serve();
    await pin(server.url, { url: '/api/v1/chat/messages/', method: 'GET', name: 'empty' });

    const res = await fetch(`${server.url}/api/v1/chat/messages/`, {
      headers: { 'x-mockr-scenario': 'down' },
    });
    expect(res.status).toBe(503);
  });

  it('keeps the global pin as a fallback for endpoints with no pin of their own', async () => {
    const server = await serve();
    await pin(server.url, { name: 'empty' });
    await pin(server.url, { url: '/api/v1/chat/messages/', method: 'GET', name: 'down' });

    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: [] });
    expect((await fetch(`${server.url}/api/v1/chat/messages/`)).status).toBe(503);
  });

  it('clears every pin with DELETE', async () => {
    const server = await serve();
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });
    await pin(server.url, { name: 'empty' });

    const res = await fetch(`${server.url}/__mockr/request-scenario`, { method: 'DELETE' });
    expect(res.status).toBe(200);

    expect(await getJson(`${server.url}${HISTORY_PATH}`)).toEqual({ broadcasts: ['sent'] });
    expect(await getJson(`${server.url}/api/v1/chat/messages/`)).toEqual({ messages: ['hi'] });
  });

  it('rejects a name the endpoint does not declare', async () => {
    const server = await serve();
    const res = await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'down' });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('empty') });
  });

  it('rejects an unknown url', async () => {
    const server = await serve();
    const res = await pin(server.url, { url: '/api/v1/nope/', method: 'GET', name: 'empty' });

    expect(res.status).toBe(400);
  });

  it('rejects an ambiguous url when the verb is omitted', async () => {
    const server = await mockr<Endpoints>({
      endpoints: mockGroup<Endpoints>()
        .get('/api/v1/chat/messages/', { scenarios: { empty: { messages: [] } }, fn: () => ({ messages: ['hi'] }) })
        .post('/api/v1/chat/messages/', { scenarios: { empty: { messages: [] } }, fn: () => ({ messages: [] }) })
        .done(),
    });
    open.push(server);

    const res = await pin(server.url, { url: '/api/v1/chat/messages/', name: 'empty' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('method') });
  });
});

describe('GET /__mockr/state', () => {
  it('reports every scenario site with its group, names, and pin', async () => {
    const server = await serve();
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });

    const state = await getJson(`${server.url}/__mockr/state`);

    expect(state).toMatchObject({
      activeScenario: null,
      requestScenario: { global: null },
    });
    expect(state.requestScenario.endpoints).toEqual(
      expect.arrayContaining([
        { group: 'broadcast', url: HISTORY_URL, method: 'GET', names: ['empty'], pinned: 'empty' },
        { group: 'chat', url: '/api/v1/chat/messages/', method: 'GET', names: ['empty', 'down'], pinned: null },
        { group: 'chat', url: '/api/v1/chat/typing/', method: 'POST', names: ['slow'], pinned: null },
      ]),
    );
  });

  it('reports the global pin', async () => {
    const server = await serve();
    await pin(server.url, { name: 'empty' });

    const state = await getJson(`${server.url}/__mockr/state`);
    expect(state.requestScenario.global).toBe('empty');
  });
});

interface SiteState { group: string; url: string; method: string; names: string[]; pinned: string | null }
interface PanelState { scenarios: string[]; activeScenario: string | null; requestScenario: { global: string | null; endpoints: SiteState[] } }
/** What the control panel renders the scenarios page from. */
const panelState = async (url: string): Promise<PanelState> =>
  (await (await fetch(`${url}/__mockr/state`)).json()) as PanelState;

describe('domain grouping', () => {
  it('uses the name given to mockGroup', async () => {
    const [def] = broadcastGroup() as unknown as Array<{ group?: string }>;
    expect(def.group).toBe('broadcast');
  });

  it('leaves the group off when mockGroup is unnamed', async () => {
    const [def] = chatGroup() as unknown as Array<{ group?: string }>;
    expect(def.group).toBeUndefined();
  });

  it('reports a group per site, so the panel can section them', async () => {
    const server = await serve();
    const sites = (await panelState(server.url)).requestScenario.endpoints;

    expect(sites.map((site) => site.group)).toContain('broadcast');
    expect(sites.map((site) => site.group)).toContain('chat');
    expect(sites).toContainEqual(expect.objectContaining({ url: HISTORY_URL, method: 'GET' }));
    expect(sites.map((site) => site.method)).toContain('POST');
  });

  it('reports the pin on its own site only', async () => {
    const server = await serve();
    await pin(server.url, { url: HISTORY_URL, method: 'GET', name: 'empty' });

    const sites = (await panelState(server.url)).requestScenario.endpoints;
    expect(sites).toContainEqual(
      expect.objectContaining({ url: HISTORY_URL, method: 'GET', pinned: 'empty' }),
    );
    // The other endpoint keeps no pin of its own.
    expect(sites).toContainEqual(
      expect.objectContaining({ url: '/api/v1/chat/messages/', method: 'GET', pinned: null }),
    );
  });
});
