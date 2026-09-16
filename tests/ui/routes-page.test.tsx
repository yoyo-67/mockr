// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { RoutesPage } from '../../src/ui/app/pages/RoutesPage.js';
import { endpoint, renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const ENDPOINTS = [
  endpoint(),
  endpoint({ url: '/api/login', verbs: ['POST'], type: 'handler', itemCount: null, group: 'login' }),
];

describe('Routes page', () => {
  it('lists every endpoint, grouped, with a collapsed CRUD badge', async () => {
    stub = stubFetch({ '/__mockr/endpoints': ENDPOINTS });
    renderPage(<RoutesPage />);

    expect(await screen.findByText('/api/todos')).toBeDefined();
    expect(screen.getByText('/api/login')).toBeDefined();
    // Five CRUD verbs collapse to one badge; a single-verb route keeps its verb.
    expect(screen.getByText('CRUD')).toBeDefined();
    expect(screen.getByText('POST')).toBeDefined();
    expect(screen.queryByText('PATCH')).toBeNull();
    // One collapsible section per derived group.
    expect(screen.getAllByRole('group').map((section) => section.textContent)).toEqual([
      expect.stringContaining('todos'),
      expect.stringContaining('login'),
    ]);
  });

  it('filters by url, group or verb', async () => {
    stub = stubFetch({ '/__mockr/endpoints': ENDPOINTS });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.change(screen.getByPlaceholderText(/Filter routes/), { target: { value: 'login' } });

    expect(screen.queryByText('/api/todos')).toBeNull();
    expect(screen.getByText('/api/login')).toBeDefined();
  });

  it('commits a delay on Enter', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'PUT /__mockr/endpoints/%2Fapi%2Ftodos/delay': { url: '/api/todos', delay: 450 },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    const input = screen.getAllByPlaceholderText('off')[0];
    fireEvent.change(input, { target: { value: '450' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/__mockr/endpoints/%2Fapi%2Ftodos/delay',
          body: { value: 450 },
        }),
      );
    });
  });

  it('accepts a jitter window and rejects nonsense without calling the API', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'PUT /__mockr/endpoints/%2Fapi%2Ftodos/delay': { url: '/api/todos', delay: { min: 100, max: 400 } },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    const input = screen.getAllByPlaceholderText('off')[0];
    fireEvent.change(input, { target: { value: '100-400' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(stub!.calls.some((call) => call.method === 'PUT')).toBe(true);
    });

    fireEvent.change(input, { target: { value: 'soon' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText(/Delay must be/)).toBeDefined();
    expect(stub!.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('clears a delay when the field is emptied', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': [endpoint({ delay: 300 })],
      'DELETE /__mockr/endpoints/%2Fapi%2Ftodos/delay': { url: '/api/todos', delay: null },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    const input = screen.getByDisplayValue('300');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: '/__mockr/endpoints/%2Fapi%2Ftodos/delay' }),
      );
    });
  });

  it('sets a per-route fault from the preset buttons', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'PUT /__mockr/endpoints/%2Fapi%2Ftodos/fault': { url: '/api/todos', fault: { rate: 1, status: 503 } },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getAllByTitle('Always fail with 503')[0]);

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/__mockr/endpoints/%2Fapi%2Ftodos/fault',
          body: { rate: 1, status: 503 },
        }),
      );
    });
  });

  it('clears a fault with the off preset', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': [endpoint({ fault: { rate: 1, status: 500 } })],
      'DELETE /__mockr/endpoints/%2Fapi%2Ftodos/fault': { url: '/api/todos', fault: null },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getByTitle('No fault'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: '/__mockr/endpoints/%2Fapi%2Ftodos/fault' }),
      );
    });
  });

  it('toggles an endpoint off', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'POST /__mockr/endpoints/toggle': { url: '/api/todos', enabled: false },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getAllByText('Disable')[0]);

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/__mockr/endpoints/toggle',
          body: { url: '/api/todos', enabled: false },
        }),
      );
    });
  });

  it('opens the store editor and saves edited JSON', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'GET /__mockr/endpoints/%2Fapi%2Ftodos/data': { url: '/api/todos', kind: 'list', data: [{ id: '1' }] },
      'PUT /__mockr/endpoints/%2Fapi%2Ftodos/data': { url: '/api/todos', kind: 'list', data: [{ id: '9' }] },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getByText('Data'));
    const area = await screen.findByDisplayValue(/"id": "1"/);

    fireEvent.change(area, { target: { value: '[{"id":"9"}]' } });
    fireEvent.click(screen.getByText('Save store'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/__mockr/endpoints/%2Fapi%2Ftodos/data',
          body: { data: [{ id: '9' }] },
        }),
      );
    });
  });

  it('refuses to save invalid JSON', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'GET /__mockr/endpoints/%2Fapi%2Ftodos/data': { url: '/api/todos', kind: 'list', data: [] },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getByText('Data'));
    const area = await screen.findByDisplayValue('[]');
    fireEvent.change(area, { target: { value: '[{' } });
    fireEvent.click(screen.getByText('Save store'));

    expect(await screen.findByText(/Invalid JSON/)).toBeDefined();
    expect(stub!.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('surfaces the server error message when a write is refused', async () => {
    stub = stubFetch({
      '/__mockr/endpoints': ENDPOINTS,
      'POST /__mockr/endpoints/toggle': () => {
        throw new Error('boom');
      },
    });
    renderPage(<RoutesPage />);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getAllByText('Disable')[0]);
    expect(await screen.findByRole('status')).toBeDefined();
  });
});
