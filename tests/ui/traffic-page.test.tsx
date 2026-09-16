// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { TrafficPage } from '../../src/ui/app/pages/TrafficPage.js';
import { FakeEventSource, logEntry, renderPage, stubEventSource, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
let restoreSse: (() => void) | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  restoreSse?.();
  stub = null;
  restoreSse = null;
});

function mount(entries: unknown[] = [], extra: Record<string, unknown> = {}) {
  stub = stubFetch({ '/__mockr/requests?limit=200': { capacity: 200, entries }, ...extra });
  restoreSse = stubEventSource();
  return renderPage(<TrafficPage />);
}

describe('Traffic page', () => {
  it('seeds from the request log', async () => {
    mount([logEntry(), logEntry({ id: 'req-2', path: '/nope', status: 404, source: '404', endpoint: null })]);

    expect(await screen.findByText('/api/todos')).toBeDefined();
    expect(screen.getByText('/nope')).toBeDefined();
  });

  it('subscribes to the SSE stream and prepends arrivals', async () => {
    mount([]);
    await screen.findByText(/Waiting for traffic/);

    const stream = FakeEventSource.instances[0];
    expect(stream.url).toBe('/__mockr/requests/stream');

    stream.onopen?.();
    stream.emit(logEntry({ id: 'live-1', path: '/api/live' }));

    expect(await screen.findByText('/api/live')).toBeDefined();
    expect(screen.getByText('live')).toBeDefined();
  });

  it('ignores a heartbeat frame that is not JSON', async () => {
    mount([]);
    const stream = FakeEventSource.instances[0];
    expect(() => stream.onmessage?.({ data: ': ping' })).not.toThrow();
  });

  it('pauses the view while still collecting arrivals', async () => {
    mount([]);
    const stream = FakeEventSource.instances[0];

    fireEvent.click(await screen.findByText('Pause'));
    stream.emit(logEntry({ id: 'live-2', path: '/api/hidden' }));
    expect(screen.queryByText('/api/hidden')).toBeNull();

    fireEvent.click(screen.getByText('Resume'));
    expect(await screen.findByText('/api/hidden')).toBeDefined();
  });

  it('filters by source', async () => {
    mount([logEntry(), logEntry({ id: 'req-2', path: '/nope', status: 404, source: '404', endpoint: null })]);
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getByRole('button', { name: '404' }));

    expect(screen.queryByText('/api/todos')).toBeNull();
    expect(screen.getByText('/nope')).toBeDefined();
  });

  it('shows bodies and a console link for the selected request', async () => {
    mount([logEntry({ requestBody: { title: 'write tests' }, responseBody: [{ id: '1' }] })]);

    fireEvent.click(await screen.findByText('/api/todos'));

    expect(await screen.findByText('Request body')).toBeDefined();
    expect(screen.getByText(/write tests/)).toBeDefined();
    expect(screen.getByText('Open in console').getAttribute('href')).toBe(
      '/__mockr/ui/console?path=%2Fapi%2Ftodos&method=GET',
    );
  });

  it('clears the log through the control API', async () => {
    mount([logEntry()], { 'DELETE /__mockr/requests': { cleared: true } });
    await screen.findByText('/api/todos');

    fireEvent.click(screen.getByText('Clear'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: '/__mockr/requests' }),
      );
    });
    expect(screen.queryByText('/api/todos')).toBeNull();
  });
});
