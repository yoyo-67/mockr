/**
 * Mock definitions shared by the worker and (if you want) a node server.
 *
 * `mockGroup` comes from `@yoyo-org/mockr/browser` on purpose: the package root
 * also exports `mockr()`, which pulls the node server — and `node:http` with it
 * — into a bundle that cannot have it. The builder is the same module either
 * way, so this file still works under the node server.
 */
import { mockGroup } from '../../src/browser/index.js';

export type Todo = { id: number; title: string; done: boolean };
export type Project = { id: number; name: string };

type Endpoints = {
  '/api/todos': Todo[];
  '/api/projects': Project[];
};

export const todos = mockGroup<Endpoints>({ name: 'todos' })
  .data('/api/todos', [
    { id: 1, title: 'MOCKED: buy milk', done: false },
    { id: 2, title: 'MOCKED: walk dog', done: true },
  ])
  .get('/api/todos', {
    scenarios: {
      empty: () => [],
      one: () => [{ id: 9, title: 'MOCKED: only one', done: false }],
    },
    fn: (_req, ctx) => ctx.endpoint('/api/todos').data,
  })
  .done();

export const projects = mockGroup<Endpoints>({ name: 'projects' })
  .data('/api/projects', [{ id: 1, name: 'MOCKED: Site A' }])
  .done();

export const groups = [todos, projects];
