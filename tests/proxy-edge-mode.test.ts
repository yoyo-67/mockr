import { describe, it, expect, afterEach } from 'vitest';
import { createServer, request, type Server as HttpServer, type IncomingHttpHeaders } from 'node:http';
import { mockr } from '../src/index.js';

/**
 * `fetch` refuses to set `Host` (forbidden header name), and Host is exactly
 * what edge mode reads — so these go over node:http, the way a browser does.
 */
function rawRequest(
  base: string,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders }> {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: opts.method ?? 'GET', headers: opts.headers },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

interface Backend {
  url: string;
  close: () => Promise<void>;
  lastHeaders: () => IncomingHttpHeaders;
  setCookies: (cookies: string[]) => void;
}

function spawnBackend(): Promise<Backend> {
  let captured: IncomingHttpHeaders = {};
  let cookies: string[] = [];
  const httpServer: HttpServer = createServer((req, res) => {
    captured = req.headers;
    const headers: Record<string, string | string[]> = { 'Content-Type': 'application/json' };
    if (cookies.length) headers['Set-Cookie'] = cookies;
    res.writeHead(200, headers);
    res.end(JSON.stringify({ ok: true }));
  });
  return new Promise((resolve) => {
    httpServer.listen(0, () => {
      const addr = httpServer.address();
      if (!addr || typeof addr === 'string') throw new Error('no address');
      resolve({
        url: `http://localhost:${addr.port}`,
        close: () => new Promise<void>((r, rj) => httpServer.close((e) => (e ? rj(e) : r()))),
        lastHeaders: () => captured,
        setCookies: (c) => { cookies = c; },
      });
    });
  });
}

/**
 * Edge mode = mockr is the origin the browser talks to (a hosted mock server
 * behind a load balancer), not a hop behind a dev server. Nothing upstream of
 * mockr sets `x-forwarded-host`, so mockr has to declare the browser's host
 * itself or the upstream builds SSO redirects pointing at its own hostname.
 */
describe('proxy.edge', () => {
  const open: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (open.length) {
      const s = open.pop()!;
      try { await s.close(); } catch { /* already closed */ }
    }
  });

  it('forwards the browser-facing host as x-forwarded-host', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    await rawRequest(server.url, '/api/whoami', { headers: { Host: 'mocks.example.com' } });

    expect(backend.lastHeaders()['x-forwarded-host']).toBe('mocks.example.com');
  });

  it('aligns Origin and Referer with the browser-facing host', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    await rawRequest(server.url, '/api/csrf-protected', {
      method: 'POST',
      headers: { Host: 'mocks.example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: true }),
    });

    const h = backend.lastHeaders();
    expect(h['origin']).toBe('http://mocks.example.com');
    expect(h['referer']).toBe('http://mocks.example.com/api/csrf-protected');
  });

  it('keeps an x-forwarded-host set by a proxy in front of it', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    await rawRequest(server.url, '/api/whoami', {
      headers: { Host: 'mocks.example.com', 'X-Forwarded-Host': 'localhost:3000' },
    });

    expect(backend.lastHeaders()['x-forwarded-host']).toBe('localhost:3000');
  });

  it('declares its own scheme as x-forwarded-proto when nothing in front did', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    await rawRequest(server.url, '/api/whoami', { headers: { Host: 'mocks.example.com' } });

    // Paired with x-forwarded-host: an upstream reading the forwarded host to
    // build a redirect needs the scheme from the same source, or it builds
    // https:// links to a plain-http mock server.
    expect(backend.lastHeaders()['x-forwarded-proto']).toBe('http');
  });

  it('keeps an x-forwarded-proto set by a load balancer in front of it', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    await rawRequest(server.url, '/api/whoami', {
      headers: { Host: 'mocks.example.com', 'X-Forwarded-Proto': 'https' },
    });

    expect(backend.lastHeaders()['x-forwarded-proto']).toBe('https');
  });

  it('keeps Secure on upstream cookies so an https origin can store them', async () => {
    const backend = await spawnBackend();
    open.push(backend);
    backend.setCookies(['sessionid=abc; Path=/; Domain=api.example.com; Secure; HttpOnly']);

    const server = await mockr({ proxy: { target: backend.url, edge: true } });
    open.push(server);

    const res = await fetch(`${server.url}/api/login`);
    const cookie = res.headers.getSetCookie()[0];

    // Domain still goes — upstream scopes it to its own host, which never
    // matches the mock host. Secure stays: the mock host is served over TLS.
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).toMatch(/Secure/i);
  });

  it('is off by default — no host is invented for a plain dev-server hop', async () => {
    const backend = await spawnBackend();
    open.push(backend);

    const server = await mockr({ proxy: { target: backend.url } });
    open.push(server);

    await rawRequest(server.url, '/api/whoami', { headers: { Host: 'localhost:4000' } });

    expect(backend.lastHeaders()['x-forwarded-host']).toBeUndefined();
  });

  it('is off by default — Secure is still stripped for http localhost', async () => {
    const backend = await spawnBackend();
    open.push(backend);
    backend.setCookies(['sessionid=abc; Path=/; Secure; HttpOnly']);

    const server = await mockr({ proxy: { target: backend.url } });
    open.push(server);

    const res = await fetch(`${server.url}/api/login`);

    expect(res.headers.getSetCookie()[0]).not.toMatch(/Secure/i);
  });
});
