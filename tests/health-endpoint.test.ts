import { describe, it, expect, afterEach } from 'vitest';
import { mockr } from '../src/index.js';

/**
 * A hosted mockr sits behind a load balancer and a kubelet, both of which poll
 * a URL to decide whether the pod takes traffic. They need one cheap route
 * that answers before any mock, proxy target or upstream is reachable.
 */
describe('GET /__mockr/health', () => {
  const open: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (open.length) {
      const s = open.pop()!;
      try { await s.close(); } catch { /* already closed */ }
    }
  });

  it('answers 200 with no endpoints and no proxy target configured', async () => {
    const server = await mockr({});
    open.push(server);

    const res = await fetch(`${server.url}/__mockr/health`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('answers 200 while the proxy target is unreachable', async () => {
    // A dead upstream must not fail the probe, or one flaky dev env takes the
    // mock server's pod out of service.
    const server = await mockr({ proxy: { target: 'http://127.0.0.1:1' } });
    open.push(server);

    const res = await fetch(`${server.url}/__mockr/health`);

    expect(res.status).toBe(200);
  });

  it('answers HEAD, which is what ALB target-group checks send', async () => {
    const server = await mockr({});
    open.push(server);

    const res = await fetch(`${server.url}/__mockr/health`, { method: 'HEAD' });

    expect(res.status).toBe(200);
  });

  it('stays out of the request log so probe traffic does not fill it', async () => {
    const server = await mockr({});
    open.push(server);

    await fetch(`${server.url}/__mockr/health`);
    const log = (await (await fetch(`${server.url}/__mockr/requests`)).json()) as { entries: unknown[] };

    expect(log.entries).toEqual([]);
  });
});
