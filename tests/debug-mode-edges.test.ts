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

function spawnBackend(status: number, body = ''): Promise<{ url: string; close: () => Promise<void> }> {
  const httpServer: HttpServer = createServer((_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body);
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

describe('debug mode — edge cases', () => {
  it('404 with no proxy: source 404, no forward target', async () => {
    const server = await mockr({ debug: true, endpoints: [] });
    open.push(server);
    const res = await fetch(`${server.url}/api/nothing`);
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.mockr_debug).toBe(true);
    expect(json.source).toBe('404');
    expect(json.forwardedTo).toBeNull();
    expect(json.why).toContain('no proxy');
  });

  it('proxied 404: source proxy, upstream target + status reported', async () => {
    const backend = await spawnBackend(404);
    open.push(backend);
    const server = await mockr({ debug: true, proxy: { target: backend.url }, endpoints: [] });
    open.push(server);
    const res = await fetch(`${server.url}/api/unmocked`);
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.source).toBe('proxy');
    expect(json.forwardedTo).toContain(backend.url);
    expect(json.upstreamStatus).toBe(404);
  });

  it('mock handler 500: source mock, factual why', async () => {
    const defs = mockGroup<{ '/api/boom': unknown }>().get('/api/boom', () => ({ status: 500, body: { e: 1 } })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/boom`);
    const json = await res.json();
    expect(json.source).toBe('mock');
    expect(json.why).toContain('500');
  });

  it('reports empty injectedHeaders when no proxy.headers are configured', async () => {
    const backend = await spawnBackend(403);
    open.push(backend);
    const defs = mockGroup<{ '/api/p': unknown }>().get('/api/p', (_r, c) => c.forward()).done();
    const server = await mockr({ debug: true, proxy: { target: backend.url }, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/p`);
    const json = await res.json();
    expect(json.injectedHeaders).toEqual([]);
  });

  it('truncates a large body preview', async () => {
    const big = 'x'.repeat(5000);
    const defs = mockGroup<{ '/api/big': unknown }>().get('/api/big', () => ({ status: 422, body: { big } })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/big`);
    const json = await res.json();
    expect(json.bodyPreview.length).toBeLessThanOrEqual(1000);
  });

  it('leaves a 2xx forward untouched', async () => {
    const backend = await spawnBackend(200, JSON.stringify({ ok: true }));
    open.push(backend);
    const defs = mockGroup<{ '/api/good': unknown }>().get('/api/good', (_r, c) => c.forward()).done();
    const server = await mockr({ debug: true, proxy: { target: backend.url }, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/good`);
    const json = await res.json();
    expect(json.mockr_debug).toBeUndefined();
    expect(json.ok).toBe(true);
  });

  it('does NOT wrap control routes like /__mockr/openapi.json', async () => {
    const server = await mockr({ debug: true, endpoints: [] });
    open.push(server);
    const res = await fetch(`${server.url}/__mockr/openapi.json`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.openapi).toBe('3.1.0');
  });

  it('wrong verb on a single-handler route falls through to a (wrapped) 404', async () => {
    const defs = mockGroup<{ '/api/only-get': unknown }>().get('/api/only-get', () => ({ body: {} })).done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/only-get`, { method: 'POST' });
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.mockr_debug).toBe(true);
    expect(json.source).toBe('404');
  });

  it('a 405 from a methods-map wrong verb is NOT wrapped (early Allow response)', async () => {
    // Documents current behaviour: the methods-map 405 path responds with an
    // `Allow` header BEFORE the debug hook, so it is not wrapped. The Allow
    // header already says what's wrong (which verbs are valid).
    const defs = mockGroup<{ '/api/m': unknown }>()
      .get('/api/m', () => ({ body: {} }))
      .post('/api/m', () => ({ body: {} }))
      .done();
    const server = await mockr({ debug: true, endpoints: defs as never });
    open.push(server);
    const res = await fetch(`${server.url}/api/m`, { method: 'DELETE' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toMatch(/GET|POST/);
    expect(await res.text()).toBe('');
  });
});
