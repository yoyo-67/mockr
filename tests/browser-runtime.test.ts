import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { mockGroup } from '../src/index.js';
import { createBrowserRuntime } from '../src/browser/runtime.js';

type Todo = { id: number; title: string; done: boolean };
type Endpoints = {
  '/api/todos': Todo[];
  '/api/todos/:id': Todo;
};

const todos = () =>
  mockGroup<Endpoints>()
    .data('/api/todos', [
      { id: 1, title: 'Buy milk', done: false },
      { id: 2, title: 'Walk dog', done: true },
    ])
    .done();

/**
 * The browser runtime is the same mock dispatch without a node server under it:
 * one request in, one response out, or `null` for "not mocked — let it hit the
 * network". A service worker is then a fetch listener over this.
 */
describe('createBrowserRuntime', () => {
  it('serves a mocked list store', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const res = await runtime.handle(new Request('https://app.example.com/api/todos'));

    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual([
      { id: 1, title: 'Buy milk', done: false },
      { id: 2, title: 'Walk dog', done: true },
    ]);
  });

  it('returns null for a route it does not mock, so the caller can hit the network', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const res = await runtime.handle(new Request('https://app.example.com/api/projects'));

    expect(res).toBeNull();
  });

  it('inserts through default list CRUD and serves the mutation back', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const created = await runtime.handle(
      new Request('https://app.example.com/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 3, title: 'Water plants', done: false }),
      }),
    );

    expect(created?.status).toBe(201);
    const listed = await runtime.handle(new Request('https://app.example.com/api/todos'));
    expect((await listed?.json()) as Todo[]).toHaveLength(3);
  });

  it('serves one item off the list by id', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const res = await runtime.handle(new Request('https://app.example.com/api/todos/2'));

    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ id: 2, title: 'Walk dog', done: true });
  });

  it('patches one item off the list by id', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const res = await runtime.handle(
      new Request('https://app.example.com/api/todos/1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ done: true }),
      }),
    );

    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ id: 1, title: 'Buy milk', done: true });
  });

  it('deletes one item off the list by id', async () => {
    const runtime = createBrowserRuntime({ groups: [todos()] });

    const res = await runtime.handle(
      new Request('https://app.example.com/api/todos/1', { method: 'DELETE' }),
    );

    expect(res?.status).toBe(200);
    const listed = await runtime.handle(new Request('https://app.example.com/api/todos'));
    expect((await listed?.json()) as Todo[]).toEqual([{ id: 2, title: 'Walk dog', done: true }]);
  });

  it('runs a handler verb and passes it the path params', async () => {
    const group = mockGroup<{ '/api/todos/:id/label': { label: string } }>()
      .get('/api/todos/:id/label', (req) => ({ label: `todo-${req.params.id}` }))
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const res = await runtime.handle(new Request('https://app.example.com/api/todos/7/label'));

    expect(await res?.json()).toEqual({ label: 'todo-7' });
  });

  it('gives a handler the request body and its own store through ctx', async () => {
    const group = mockGroup<Endpoints>()
      .data('/api/todos', [{ id: 1, title: 'Buy milk', done: false }])
      .post('/api/todos', {
        body: z.object({ title: z.string() }),
        fn: (req, ctx) => {
          ctx.endpoint('/api/todos').insert({ id: 9, title: req.body.title, done: false });

          return ctx.endpoint('/api/todos').data;
        },
      })
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const res = await runtime.handle(
      new Request('https://app.example.com/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'From handler' }),
      }),
    );

    expect(await res?.json()).toEqual([
      { id: 1, title: 'Buy milk', done: false },
      { id: 9, title: 'From handler', done: false },
    ]);
  });

  it('rejects a body that fails the handler schema with a 400', async () => {
    const group = mockGroup<Endpoints>()
      .post('/api/todos', {
        body: z.object({ title: z.string() }),
        fn: () => [],
      })
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const res = await runtime.handle(
      new Request('https://app.example.com/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 42 }),
      }),
    );

    expect(res?.status).toBe(400);
  });

  it('honours a custom status returned by a handler', async () => {
    const group = mockGroup<{ '/api/todos': Todo[] }>()
      .get('/api/todos', (_req, ctx) => ctx.error(503, 'backend down'))
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const res = await runtime.handle(new Request('https://app.example.com/api/todos'));

    expect(res?.status).toBe(503);
  });

  it('picks a per-request scenario off the query string', async () => {
    const group = mockGroup<{ '/api/todos': Todo[] }>()
      .get('/api/todos', {
        scenarios: { empty: () => [] },
        fn: () => [{ id: 1, title: 'Buy milk', done: false }],
      })
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const plain = await runtime.handle(new Request('https://app.example.com/api/todos'));
    const empty = await runtime.handle(
      new Request('https://app.example.com/api/todos?_scenario=empty'),
    );

    expect((await plain?.json()) as Todo[]).toHaveLength(1);
    expect(await empty?.json()).toEqual([]);
  });

  it('leaves a verb the endpoint does not declare to the network', async () => {
    const group = mockGroup<{ '/api/todos': Todo[] }>()
      .get('/api/todos', () => [])
      .done();
    const runtime = createBrowserRuntime({ groups: [group] });

    const res = await runtime.handle(
      new Request('https://app.example.com/api/todos', { method: 'POST' }),
    );

    expect(res).toBeNull();
  });
});
