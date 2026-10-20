import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';
import { spawnBackend, trackClose } from './test-utils.js';

const track = trackClose();
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tempFile() {
  const dir = await mkdtemp(join(tmpdir(), 'mockr-temp-'));
  dirs.push(dir);
  return join(dir, 'temp-scenarios.json');
}

type Endpoints = { '/api/users': { id: string; name: string }[]; '/api/users/:id': { id: string } };

async function serve(extra: Record<string, unknown> = {}) {
  const defs = mockGroup<Endpoints>()
    .data('/api/users', [{ id: '1', name: 'Ada' }])
    .get('/api/users/:id', (req) => ({ id: req.params.id }))
    .done();
  const file = (extra.tempScenariosFile as string | undefined) ?? (await tempFile());
  const server = track(await mockr({ endpoints: defs as never, tempScenariosFile: file, ...extra }));
  return { server, file };
}

const send = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const EMPTY_USERS = {
  name: 'no users',
  source: 'agent',
  match: { method: 'GET', path: '/api/users' },
  response: { status: 200, body: [] },
};

describe('temp scenarios — create', () => {
  it('creates a record with id, source, createdAt and enabled', async () => {
    const { server } = await serve();
    const res = await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS);
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created).toMatchObject({
      name: 'no users',
      source: 'agent',
      enabled: true,
      match: { method: 'GET', path: '/api/users' },
      response: { status: 200, body: [] },
    });
    expect(typeof created.id).toBe('string');
    expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);

    const list = await (await fetch(`${server.url}/__mockr/temp-scenarios`)).json();
    expect(list.scenarios).toHaveLength(1);
    expect(list.scenarios[0].id).toBe(created.id);
  });

  it('defaults method to GET, status to 200 and source to api', async () => {
    const { server } = await serve();
    const created = await (
      await send(`${server.url}/__mockr/temp-scenarios`, 'POST', { name: 'x', match: { path: '/api/users' } })
    ).json();
    expect(created).toMatchObject({ source: 'api', match: { method: 'GET' }, response: { status: 200 } });
  });

  it('rejects bad input with a 400 naming the problem', async () => {
    const { server } = await serve();
    const cases: Array<[unknown, RegExp]> = [
      [{ match: { path: '/x' } }, /name/],
      [{ name: 'x' }, /match/],
      [{ name: 'x', match: { path: 'x' } }, /match\.path/],
      [{ name: 'x', match: { path: '/__mockr/state' } }, /control routes/],
      [{ name: 'x', match: { method: 'FETCH', path: '/x' } }, /match\.method/],
      [{ name: 'x', match: { path: '/x' }, response: { status: 9 } }, /status/],
      [{ name: 'x', match: { path: '/x' }, response: { delay: -1 } }, /delay/],
      [{ name: 'x', url: '/x' }, /unknown key 'url'/],
    ];
    for (const [body, message] of cases) {
      const res = await send(`${server.url}/__mockr/temp-scenarios`, 'POST', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json()).error, JSON.stringify(body)).toMatch(message);
    }
  });
});

describe('temp scenarios — precedence', () => {
  it('overrides a file-defined data endpoint while enabled', async () => {
    const { server } = await serve();
    const created = await (await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();

    const res = await fetch(`${server.url}/api/users`);
    expect(res.headers.get('x-mockr-temp-scenario')).toBe(created.id);
    expect(await res.json()).toEqual([]);
  });

  it('matches :param patterns with the router mockr already uses', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', {
      name: 'user gone',
      match: { method: 'GET', path: '/api/users/:id' },
      response: { status: 404, body: { detail: 'gone' }, headers: { 'X-Extra': 'yes' } },
    });

    const res = await fetch(`${server.url}/api/users/42`);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-extra')).toBe('yes');
    expect(await res.json()).toEqual({ detail: 'gone' });
  });

  it('only matches its own method', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', {
      ...EMPTY_USERS,
      match: { method: 'POST', path: '/api/users' },
      response: { status: 500 },
    });

    expect(await (await fetch(`${server.url}/api/users`)).json()).toHaveLength(1);
    expect((await send(`${server.url}/api/users`, 'POST', { id: '2' })).status).toBe(500);
  });

  it('serves a path no endpoint defines, ahead of the proxy', async () => {
    const backend = track(await spawnBackend({ from: 'upstream' }));
    const { server } = await serve({ proxy: { target: backend.url } });
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', {
      name: 'upstream override',
      match: { path: '/api/elsewhere' },
      response: { body: { from: 'temp' } },
    });

    expect(await (await fetch(`${server.url}/api/elsewhere`)).json()).toEqual({ from: 'temp' });
    expect(backend.hits()).toBe(0);
  });

  it('lets the newest enabled match win', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', { ...EMPTY_USERS, response: { body: ['older'] } });
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', { ...EMPTY_USERS, response: { body: ['newer'] } });

    expect(await (await fetch(`${server.url}/api/users`)).json()).toEqual(['newer']);
  });

  it('applies its own delay', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', { ...EMPTY_USERS, response: { body: [], delay: 30 } });

    const res = await fetch(`${server.url}/api/users`);
    expect(res.headers.get('x-mockr-delay')).toBe('30');
  });

  it('logs the request with source temp', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS);
    await fetch(`${server.url}/api/users`);

    const log = await (await fetch(`${server.url}/__mockr/requests`)).json();
    expect(log.entries[0]).toMatchObject({ path: '/api/users', source: 'temp', endpoint: '/api/users' });
  });

  it('survives a reset', async () => {
    const { server } = await serve();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS);
    await send(`${server.url}/__mockr/reset`, 'POST');

    expect(await (await fetch(`${server.url}/api/users`)).json()).toEqual([]);
  });
});

describe('temp scenarios — toggle and delete', () => {
  it('disabling restores the normal behaviour, enabling brings it back', async () => {
    const { server } = await serve();
    const { id } = await (await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();

    const off = await send(`${server.url}/__mockr/temp-scenarios/${id}`, 'PATCH', { enabled: false });
    expect(off.status).toBe(200);
    expect((await off.json()).enabled).toBe(false);
    expect(await (await fetch(`${server.url}/api/users`)).json()).toHaveLength(1);

    await send(`${server.url}/__mockr/temp-scenarios/${id}`, 'PATCH', { enabled: true });
    expect(await (await fetch(`${server.url}/api/users`)).json()).toEqual([]);
  });

  it('PATCH replaces the response and keeps id and createdAt', async () => {
    const { server } = await serve();
    const created = await (await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();

    const updated = await (
      await send(`${server.url}/__mockr/temp-scenarios/${created.id}`, 'PATCH', { response: { status: 503 } })
    ).json();
    expect(updated).toMatchObject({ id: created.id, createdAt: created.createdAt, name: 'no users' });
    expect(updated.response).toEqual({ status: 503 });
    expect((await fetch(`${server.url}/api/users`)).status).toBe(503);
  });

  it('PATCH refuses to change the id', async () => {
    const { server } = await serve();
    const { id } = await (await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();
    const res = await send(`${server.url}/__mockr/temp-scenarios/${id}`, 'PATCH', { id: 'other' });
    expect(res.status).toBe(400);
  });

  it('DELETE removes one; DELETE on the collection removes all', async () => {
    const { server } = await serve();
    const { id } = await (await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', { ...EMPTY_USERS, name: 'second' });

    expect((await send(`${server.url}/__mockr/temp-scenarios/${id}`, 'DELETE')).status).toBe(200);
    expect((await send(`${server.url}/__mockr/temp-scenarios/${id}`, 'DELETE')).status).toBe(404);
    expect((await (await fetch(`${server.url}/__mockr/temp-scenarios`)).json()).scenarios).toHaveLength(1);

    await send(`${server.url}/__mockr/temp-scenarios`, 'DELETE');
    expect((await (await fetch(`${server.url}/__mockr/temp-scenarios`)).json()).scenarios).toHaveLength(0);
    expect(await (await fetch(`${server.url}/api/users`)).json()).toHaveLength(1);
  });

  it('404s an unknown id', async () => {
    const { server } = await serve();
    expect((await fetch(`${server.url}/__mockr/temp-scenarios/nope`)).status).toBe(404);
    expect((await send(`${server.url}/__mockr/temp-scenarios/nope`, 'PATCH', { enabled: false })).status).toBe(404);
  });
});

describe('temp scenarios — persistence', () => {
  it('writes every change to the file and reloads it on boot', async () => {
    const file = await tempFile();
    const first = await serve({ tempScenariosFile: file });
    const { id } = await (await send(`${first.server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS)).json();
    await send(`${first.server.url}/__mockr/temp-scenarios/${id}`, 'PATCH', { enabled: false });

    const onDisk = JSON.parse(await readFile(file, 'utf-8'));
    expect(onDisk.scenarios).toHaveLength(1);
    expect(onDisk.scenarios[0]).toMatchObject({ id, enabled: false, source: 'agent' });
    await first.server.close();

    const second = await serve({ tempScenariosFile: file });
    const list = await (await fetch(`${second.server.url}/__mockr/temp-scenarios`)).json();
    expect(list.file).toBe(file);
    expect(list.scenarios).toEqual(onDisk.scenarios);

    await send(`${second.server.url}/__mockr/temp-scenarios/${id}`, 'PATCH', { enabled: true });
    expect(await (await fetch(`${second.server.url}/api/users`)).json()).toEqual([]);
  });

  it('skips invalid entries and starts empty on a broken file', async () => {
    const file = await tempFile();
    await writeFile(file, '{ not json', 'utf-8');
    const broken = await serve({ tempScenariosFile: file });
    expect((await (await fetch(`${broken.server.url}/__mockr/temp-scenarios`)).json()).scenarios).toEqual([]);
    await broken.server.close();

    await writeFile(
      file,
      JSON.stringify({
        scenarios: [
          { id: 'good', createdAt: '2026-01-01T00:00:00.000Z', ...EMPTY_USERS, enabled: true },
          { id: 'bad', createdAt: '2026-01-01T00:00:00.000Z', name: 'bad', match: { path: 'nope' } },
        ],
      }),
      'utf-8',
    );
    const partial = await serve({ tempScenariosFile: file });
    const ids = (await (await fetch(`${partial.server.url}/__mockr/temp-scenarios`)).json()).scenarios.map(
      (s: { id: string }) => s.id,
    );
    expect(ids).toEqual(['good']);
  });

  it('keeps them in memory only with tempScenariosFile: false', async () => {
    const { server } = await serve({ tempScenariosFile: false });
    await send(`${server.url}/__mockr/temp-scenarios`, 'POST', EMPTY_USERS);
    const list = await (await fetch(`${server.url}/__mockr/temp-scenarios`)).json();
    expect(list.file).toBeNull();
    expect(list.scenarios).toHaveLength(1);
  });
});
