import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import { mockr } from '../src/index.js';
import { mockGroup } from '../src/mock-group.js';

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  while (open.length) {
    const s = open.pop()!;
    try { await s.close(); } catch { /* already closed */ }
  }
});

function spawnBackend(status: number): Promise<{ url: string; close: () => Promise<void> }> {
  const httpServer: HttpServer = createServer((_req, res) => {
    res.writeHead(status, { 'Content-Type': 'text/html' });
    res.end('');
  });
  return new Promise((resolve) => {
    httpServer.listen(0, () => {
      const addr = httpServer.address();
      if (!addr || typeof addr === 'string') throw new Error('no address');
      resolve({
        url: `http://localhost:${addr.port}`,
        close: () => new Promise<void>((r, rj) => httpServer.close((e) => (e ? rj(e) : r()))),
      });
    });
  });
}

describe('debug mode', () => {
  it('wraps a non-2xx mock response in a JSON diagnostic for API clients', async () => {
    const defs = mockGroup<{ '/api/x': unknown }>().get('/api/x', () => ({ status: 403, body: { error: 'nope' } })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);

    const res = await fetch(`${server.url}/api/x`, { headers: { Accept: 'application/json' } });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.mockr_debug).toBe(true);
    expect(json.status).toBe(403);
    expect(json.source).toBe('mock');
    expect(typeof json.why).toBe('string');
  });

  it('returns JSON for browser navigations too (no HTML variant)', async () => {
    const defs = mockGroup<{ '/api/x': unknown }>().get('/api/x', () => ({ status: 403, body: {} })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);

    const res = await fetch(`${server.url}/api/x`, { headers: { Accept: 'text/html' } });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const json = await res.json();
    expect(json.mockr_debug).toBe(true);
    expect(json.url).toBe('/api/x');
  });

  it('passes the response through untouched when debug is off (default)', async () => {
    const defs = mockGroup<{ '/api/x': unknown }>().get('/api/x', () => ({ status: 403, body: { error: 'nope' } })).done();
    const server = await mockr({ endpoints: defs as never });
    open.push(server);

    const res = await fetch(`${server.url}/api/x`, { headers: { Accept: 'application/json' } });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.mockr_debug).toBeUndefined();
    expect(json.error).toBe('nope');
  });

  it('leaves 2xx responses untouched even with debug on', async () => {
    const defs = mockGroup<{ '/api/ok': unknown }>().get('/api/ok', () => ({ body: { ok: true } })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);

    const res = await fetch(`${server.url}/api/ok`);
    const json = await res.json();
    expect(json).toEqual({ ok: true });
  });

  it('reports the upstream target and status for a forwarded failure', async () => {
    const backend = await spawnBackend(403);
    open.push(backend);
    const defs = mockGroup<{ '/api/proxied': unknown }>()
      .get('/api/proxied', (_req, ctx) => ctx.forward())
      .done();
    const server = await mockr({ debug: true, proxy: { target: backend.url }, endpoints: defs as never });
    open.push(server);

    const res = await fetch(`${server.url}/api/proxied`, { headers: { Accept: 'application/json' } });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.mockr_debug).toBe(true);
    expect(json.source).toBe('fwd');
    expect(json.forwardedTo).toContain(backend.url);
    expect(json.upstreamStatus).toBe(403);
    // factual statement only — no speculation about the upstream's reason
    expect(json.why).toContain('forwarded');
    expect(json.why).toContain('403');
  });
});
