// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { OverviewPage } from '../../src/ui/app/pages/OverviewPage.js';
import { App } from '../../src/ui/app/main.js';
import { endpoint, logEntry, renderPage, stubEventSource, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
let restoreSse: (() => void) | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  restoreSse?.();
  stub = null;
  restoreSse = null;
});

const STATE = {
  scenarios: ['empty'],
  activeScenario: 'empty',
  requestScenario: {
    global: null,
    endpoints: [{ group: 'users', url: '/api/users', method: 'GET', names: ['empty'], pinned: 'empty' }],
  },
};

const BASE = {
  '/__mockr/endpoints': [endpoint(), endpoint({ url: '/api/login', verbs: ['POST'], group: 'login', enabled: false })],
  '/__mockr/state': STATE,
  '/__mockr/delay': { global: 600, endpoints: [{ url: '/api/todos', method: 'ALL', delay: 250 }] },
  '/__mockr/fault': { global: null, endpoints: [{ url: '/api/todos', method: 'ALL', fault: { rate: 1, status: 500 } }] },
  '/__mockr/target': { target: 'http://localhost:8080', targets: null, enabled: true },
  '/__mockr/requests?limit=8': { capacity: 200, entries: [logEntry()] },
};

describe('Overview page', () => {
  it('summarises routes, scenario, latency, faults and proxy target', async () => {
    stub = stubFetch(BASE);
    renderPage(<OverviewPage />);

    expect(await screen.findByText('Global delay')).toBeDefined();
    expect(screen.getByText('600ms')).toBeDefined();
    // One per-route delay and one per-route fault, each noted on its own card.
    expect(screen.getAllByText('+ 1 per-route')).toHaveLength(2);
    expect(screen.getByText('http://localhost:8080')).toBeDefined();
    expect(screen.getByText('1 disabled')).toBeDefined();
    // Scenario card shows the active config scenario and the pin count.
    expect(screen.getByText('1 configured')).toBeDefined();
  });

  it('lists recent traffic and links to the live view', async () => {
    stub = stubFetch(BASE);
    renderPage(<OverviewPage />);

    // Once in the recent-traffic table, once in the routes preview.
    await waitFor(() => expect(screen.getAllByText('/api/todos')).toHaveLength(2));
    expect(screen.getByText('Live view').getAttribute('href')).toBe('/__mockr/ui/traffic');
  });

  it('says so when nothing has been served yet', async () => {
    stub = stubFetch({ ...BASE, '/__mockr/requests?limit=8': { capacity: 200, entries: [] } });
    renderPage(<OverviewPage />);

    expect(await screen.findByText(/No traffic yet/)).toBeDefined();
  });

  it('resets the server from the quick actions', async () => {
    stub = stubFetch({ ...BASE, 'POST /__mockr/reset': { reset: true } });
    renderPage(<OverviewPage />);
    await screen.findByText('Reset server');

    fireEvent.click(screen.getByText('Reset server'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(expect.objectContaining({ method: 'POST', path: '/__mockr/reset' }));
    });
  });
});

describe('page routing', () => {
  it('renders the page named by the path, and the overview for anything else', async () => {
    stub = stubFetch({
      ...BASE,
      '/__mockr/requests?limit=200': { capacity: 200, entries: [] },
      '/__mockr/openapi.json': { paths: {} },
    });

    renderPage(<App pathname="/__mockr/ui/scenarios" />);
    expect(await screen.findByRole('heading', { name: 'Scenarios' })).toBeDefined();
    cleanup();

    renderPage(<App pathname="/__mockr/" />);
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeDefined();
  });

  it('marks the current page in the nav', async () => {
    stub = stubFetch({ ...BASE, '/__mockr/requests?limit=200': { capacity: 200, entries: [] } });
    restoreSse = stubEventSource();
    renderPage(<App pathname="/__mockr/ui/traffic" />);

    const current = await screen.findByRole('link', { current: 'page' });
    expect(current.getAttribute('href')).toBe('/__mockr/ui/traffic');
  });
});
