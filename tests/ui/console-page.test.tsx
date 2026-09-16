// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { ConsolePage } from '../../src/ui/app/pages/ConsolePage.js';
import { renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  localStorage.clear();
});

const DOC = {
  tags: [{ name: 'login' }, { name: 'todos' }],
  paths: {
    '/api/todos': {
      get: { tags: ['todos'], responses: {} },
      post: { tags: ['todos'], requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } },
    },
    '/api/todos/{id}': {
      get: {
        tags: ['todos'],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
    },
    '/api/login': {
      post: {
        tags: ['login'],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                },
              },
            },
          },
        },
      },
    },
  },
};

const withDoc = (extra: Record<string, unknown> = {}) =>
  stubFetch({ '/__mockr/openapi.json': DOC, ...extra });

describe('Console page', () => {
  it('lists every operation from the live export', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);

    expect(await screen.findByText('/api/login')).toBeDefined();
    expect(screen.getAllByText('/api/todos')).toHaveLength(2); // GET + POST
    expect(screen.getByText('/api/todos/{id}')).toBeDefined();
    expect(screen.getByText('(4)')).toBeDefined();
  });

  it('filters operations by text', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);
    await screen.findByText('/api/login');

    fireEvent.change(screen.getByPlaceholderText(/Filter operations/), { target: { value: 'login' } });

    expect(screen.getByText('/api/login')).toBeDefined();
    expect(screen.queryByText('/api/todos')).toBeNull();
    expect(screen.getByText('(1 of 4)')).toBeDefined();
  });

  it('filters operations by group, with a count per group', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);
    await screen.findByText('/api/login');

    expect(screen.getByText('all (4)')).toBeDefined();
    fireEvent.click(screen.getByText('todos (3)'));

    expect(screen.queryByText('/api/login')).toBeNull();
    expect(screen.getByText('/api/todos/{id}')).toBeDefined();
  });

  it('generates a body from the selected operation schema', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);
    await screen.findByText('/api/login');

    fireEvent.click(screen.getByText('/api/login'));

    const body = await screen.findByDisplayValue(/"email": "user@example.com"/);
    // minLength 8 is honoured, so the sample passes the endpoint's own zod check.
    expect((body as HTMLTextAreaElement).value).toContain('"password": "stringxx"');
  });

  it('hides the body field for a method that carries none', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);
    await screen.findByText('/api/login');

    fireEvent.click(screen.getAllByText('/api/todos')[0]); // GET
    expect(screen.queryByText('Body')).toBeNull();

    fireEvent.click(screen.getAllByText('/api/todos')[1]); // POST
    expect(await screen.findByText('Body')).toBeDefined();
  });

  it('offers a field per path param, prefilled from its schema', async () => {
    stub = withDoc();
    renderPage(<ConsolePage />);
    await screen.findByText('/api/todos/{id}');

    fireEvent.click(screen.getByText('/api/todos/{id}'));

    expect(await screen.findByText('Path params')).toBeDefined();
    expect(screen.getByDisplayValue('string')).toBeDefined();
  });

  it('sends the request with path params and query filled in, and shows the response', async () => {
    stub = withDoc({
      'GET /api/todos/42?done=true': [{ id: '42' }],
    });
    renderPage(<ConsolePage />);
    await screen.findByText('/api/todos/{id}');

    fireEvent.click(screen.getByText('/api/todos/{id}'));
    fireEvent.change(await screen.findByDisplayValue('string'), { target: { value: '42' } });

    const [queryName] = screen.getAllByPlaceholderText('name');
    fireEvent.change(queryName, { target: { value: 'done' } });
    fireEvent.change(screen.getAllByPlaceholderText('value')[0], { target: { value: 'true' } });

    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(expect.objectContaining({ method: 'GET', path: '/api/todos/42?done=true' }));
    });
    expect(await screen.findByText('Copy body')).toBeDefined();
    expect(screen.getAllByText(/200/).length).toBeGreaterThan(0);
  });

  it('records what it sent in the history list', async () => {
    stub = withDoc({ 'GET /api/todos': [] });
    renderPage(<ConsolePage />);
    await screen.findByText('/api/login');

    fireEvent.click(screen.getAllByText('/api/todos')[0]);
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('mockr.console.history') ?? '[]')).toHaveLength(1);
    });
  });
});
