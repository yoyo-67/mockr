import { describe, it, expect } from 'vitest';
import { mockGroup } from '../src/index.js';
import { createBrowserRuntime, type BrowserRuntime } from '../src/browser/runtime.js';

interface Thing {
  id: number;
  project: string;
}

const get = (rt: BrowserRuntime, path: string) =>
  rt.handle(new Request(`https://app.example.com${path}`));

const post = (rt: BrowserRuntime, path: string, body: unknown) =>
  rt.handle(
    new Request(`https://app.example.com${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

/**
 * ADR-0002 on the browser side: a `.data` store on a param'd URL keeps one
 * store per resolved param-set. Without it, one project's writes show up in
 * another project's reads — which is exactly the bug the server fixed, and the
 * reason the browser runtime refused these stores until now.
 */
describe('browser runtime partitioned data stores', () => {
  it('seeds each param-set from its own loader run, with no bleed between them', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Thing[] }>()
          .data('/projects/:projectId/things', (req) => [{ id: 1, project: req.params.projectId }])
          .done(),
      ],
    });

    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([{ id: 1, project: 'A' }]);
    await post(rt, '/projects/A/things', { id: 2, project: 'A' });

    expect(await (await get(rt, '/projects/B/things'))?.json()).toEqual([{ id: 1, project: 'B' }]);
    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([
      { id: 1, project: 'A' },
      { id: 2, project: 'A' },
    ]);
  });

  it('clones a static seed per param-set', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Array<{ id: number; title: string }> }>()
          .data('/projects/:projectId/things', [{ id: 1, title: 'seed' }])
          .done(),
      ],
    });

    await post(rt, '/projects/A/things', { id: 2, title: 'a-only' });

    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([
      { id: 1, title: 'seed' },
      { id: 2, title: 'a-only' },
    ]);
    expect(await (await get(rt, '/projects/B/things'))?.json()).toEqual([{ id: 1, title: 'seed' }]);
  });

  it('serves one item of a partition by id', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Thing[] }>()
          .data('/projects/:projectId/things', (req) => [
            { id: 1, project: req.params.projectId },
            { id: 2, project: req.params.projectId },
          ])
          .done(),
      ],
    });

    await get(rt, '/projects/A/things');
    const res = await get(rt, '/projects/A/things/2');

    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ id: 2, project: 'A' });
  });

  it('patches one item of a partition without touching the other param-set', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Thing[] }>()
          .data('/projects/:projectId/things', (req) => [{ id: 1, project: req.params.projectId }])
          .done(),
      ],
    });

    await get(rt, '/projects/A/things');
    await rt.handle(
      new Request('https://app.example.com/projects/A/things/1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'A-edited' }),
      }),
    );

    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([{ id: 1, project: 'A-edited' }]);
    expect(await (await get(rt, '/projects/B/things'))?.json()).toEqual([{ id: 1, project: 'B' }]);
  });

  it('routes a cross-endpoint write to the current request’s param-set', async () => {
    type E = {
      '/projects/:projectId/things': Thing[];
      '/projects/:projectId/things/create': { ok: true };
    };
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<E>()
          .data('/projects/:projectId/things', (req) => [{ id: 1, project: req.params.projectId }])
          .post('/projects/:projectId/things/create', (req, ctx) => {
            ctx.endpoint('/projects/:projectId/things').insert({ id: 2, project: req.params.projectId });

            return ctx.created({ ok: true });
          })
          .done(),
      ],
    });

    await get(rt, '/projects/A/things');
    await post(rt, '/projects/A/things/create', {});

    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([
      { id: 1, project: 'A' },
      { id: 2, project: 'A' },
    ]);
    expect(await (await get(rt, '/projects/B/things'))?.json()).toEqual([{ id: 1, project: 'B' }]);
  });

  it('serves a record-shaped partition and lets a handler mutate it', async () => {
    interface Resp {
      companies: Array<{ id: string }>;
    }
    type E = {
      '/projects/:projectId/companies': Resp;
      '/projects/:projectId/companies-create': { ok: true };
    };
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<E>()
          .data('/projects/:projectId/companies', () => ({ companies: [{ id: 'a' }] }))
          .post('/projects/:projectId/companies-create', (_req, ctx) => {
            (ctx.endpoint('/projects/:projectId/companies').data as Resp).companies.push({ id: 'b' });

            return ctx.created({ ok: true });
          })
          .done(),
      ],
    });

    expect(await (await get(rt, '/projects/X/companies'))?.json()).toEqual({ companies: [{ id: 'a' }] });
    await post(rt, '/projects/X/companies-create', {});

    expect(await (await get(rt, '/projects/X/companies'))?.json()).toEqual({
      companies: [{ id: 'a' }, { id: 'b' }],
    });
  });

  it('fails loudly when a cross-endpoint write cannot resolve the param', async () => {
    type E = { '/projects/:projectId/things': Array<{ id: number }>; '/admin/bump': { ok: true } };
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<E>()
          .data('/projects/:projectId/things', () => [{ id: 1 }])
          .post('/admin/bump', (_req, ctx) => {
            // No :projectId on /admin/bump — guessing a partition would write
            // into some arbitrary project's data.
            ctx.endpoint('/projects/:projectId/things').insert({ id: 9 });

            return ctx.created({ ok: true });
          })
          .done(),
      ],
    });

    await expect(post(rt, '/admin/bump', {})).rejects.toThrow(/projectId/);
  });

  it('runs the loader once per param-set, even for concurrent first reads', async () => {
    let runs = 0;
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Array<{ id: number }> }>()
          .data('/projects/:projectId/things', async () => {
            runs++;
            await new Promise((resolve) => setTimeout(resolve, 5));

            return [{ id: runs }];
          })
          .done(),
      ],
    });

    await Promise.all([get(rt, '/projects/A/things'), get(rt, '/projects/A/things')]);

    expect(runs).toBe(1);
  });

  it('re-arms every param-set on reset', async () => {
    let runs = 0;
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Array<{ id: number }> }>()
          .data('/projects/:projectId/things', () => [{ id: ++runs }])
          .done(),
      ],
    });

    await get(rt, '/projects/A/things');
    await post(rt, '/__mockr/reset', {});

    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([{ id: 2 }]);
  });

  it('reports a partitioned store as read-only to the panel', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Array<{ id: number }> }>()
          .data('/projects/:projectId/things', () => [{ id: 1 }])
          .done(),
      ],
    });

    const listed = await get(rt, '/__mockr/endpoints');
    const rows = (await listed?.json()) as Array<{ url: string; hasParams: boolean; itemCount: number | null }>;
    expect(rows[0]).toMatchObject({ url: '/projects/:projectId/things', hasParams: true });

    const store = await get(rt, '/__mockr/endpoints/%2Fprojects%2F%3AprojectId%2Fthings/data');
    expect(await store?.json()).toMatchObject({ kind: 'partitioned' });
  });

  it('refuses a panel write to a partitioned store rather than picking a param-set', async () => {
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Array<{ id: number }> }>()
          .data('/projects/:projectId/things', () => [{ id: 1 }])
          .done(),
      ],
    });

    const res = await rt.handle(
      new Request('https://app.example.com/__mockr/endpoints/%2Fprojects%2F%3AprojectId%2Fthings/data', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: [{ id: 99 }] }),
      }),
    );

    expect(res?.status).toBe(400);
  });

  it('latches ownership on a write before any read, like the server', async () => {
    // The server's no-empty-latch rule: a write that arrives first owns the
    // store as it is rather than running the loader, so this 404s instead of
    // quietly seeding from upstream mid-write.
    const rt = createBrowserRuntime({
      groups: [
        mockGroup<{ '/projects/:projectId/things': Thing[] }>()
          .data('/projects/:projectId/things', (req) => [{ id: 1, project: req.params.projectId }])
          .done(),
      ],
    });

    const patched = await rt.handle(
      new Request('https://app.example.com/projects/A/things/1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'nope' }),
      }),
    );

    expect(patched?.status).toBe(404);
    expect(await (await get(rt, '/projects/A/things'))?.json()).toEqual([]);
  });
});
