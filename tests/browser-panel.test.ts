import { describe, it, expect } from 'vitest';
import { mockGroup } from '../src/index.js';
import { createBrowserRuntime, type BrowserRuntime } from '../src/browser/runtime.js';

function runtime(): BrowserRuntime {
  const todos = mockGroup<{ '/api/todos': Array<{ id: number }> }>()
    .data('/api/todos', [{ id: 1 }])
    .done();

  return createBrowserRuntime({ groups: [todos] });
}

const get = (rt: BrowserRuntime, path: string) =>
  rt.handle(new Request(`https://app.example.com${path}`));

/**
 * The panel is four documents plus one JS/CSS bundle. Served from the worker
 * they make the whole control panel reachable on a deployed app — no server,
 * no build step for the consumer.
 */
describe('browser runtime control panel', () => {
  it('serves the overview shell at /__mockr/', async () => {
    const res = await get(runtime(), '/__mockr/');

    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toContain('text/html');
    const html = await res?.text();
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('/__mockr/ui/app.js');
    expect(html).toContain('mockr — Overview');
  });

  it('serves a shell for every panel page', async () => {
    const rt = runtime();

    for (const [id, title] of [
      ['routes', 'Routes'],
      ['scenarios', 'Scenarios'],
      ['settings', 'Settings'],
    ]) {
      const res = await get(rt, `/__mockr/ui/${id}`);

      expect(res?.status).toBe(200);
      expect(await res?.text()).toContain(`mockr — ${title}`);
    }
  });

  it('404s an unknown panel page instead of serving the shell', async () => {
    const res = await get(runtime(), '/__mockr/ui/nope');

    expect(res?.status).toBe(404);
  });

  it('serves the panel bundle', async () => {
    const res = await get(runtime(), '/__mockr/ui/app.js');

    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toContain('javascript');
    expect((await res?.text())?.length ?? 0).toBeGreaterThan(1000);
  });

  it('serves the panel stylesheet', async () => {
    const res = await get(runtime(), '/__mockr/ui/app.css');

    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toContain('text/css');
    expect((await res?.text())?.length ?? 0).toBeGreaterThan(100);
  });

  it('serves the Swagger page, which the panel links to', async () => {
    const res = await get(runtime(), '/__mockr/swagger');

    expect(res?.status).toBe(200);
    expect(await res?.text()).toContain('/__mockr/openapi.json');
  });
});
