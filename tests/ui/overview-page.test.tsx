// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { OverviewPage } from '../../src/ui/app/pages/OverviewPage.js';
import { App } from '../../src/ui/app/main.js';
import { endpoint, renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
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
};

describe('Overview page', () => {
  it('says requests fall through to the network when a service worker is serving', async () => {
    // The same panel serves two runtimes. Under a worker there is no proxy
    // target at all — an unmocked request is simply the one the app would have
    // made — so saying "unmocked → 404" there would be a lie.
    stub = stubFetch({
      ...BASE,
      '/__mockr/target': { target: null, targets: null, enabled: false, runtime: 'worker' },
    });
    renderPage(<OverviewPage />);

    expect(await screen.findByText('unmocked → network')).toBeDefined();
    expect(screen.getByText(/service worker/i)).toBeDefined();
  });

  it('says unmocked requests 404 when a server with no target is serving', async () => {
    stub = stubFetch({
      ...BASE,
      '/__mockr/target': { target: null, targets: null, enabled: false, runtime: 'server' },
    });
    renderPage(<OverviewPage />);

    expect(await screen.findByText('unmocked → 404')).toBeDefined();
  });

  it('summarises routes, scenario, latency, faults and proxy target', async () => {
    stub = stubFetch(BASE);
    renderPage(<OverviewPage />);

    expect(await screen.findByText('Global delay')).toBeDefined();
    expect(screen.getByText('600ms')).toBeDefined();
    // One per-route delay and one per-route fault, each noted on its own card.
    expect(screen.getAllByText('+ 1 per-route')).toHaveLength(2);
    expect(screen.getByText('http://localhost:8080')).toBeDefined();
    expect(screen.getByText('1 disabled')).toBeDefined();
    expect(screen.getByText('empty')).toBeDefined();
    expect(screen.getByText('1 endpoint pins')).toBeDefined();
  });

  it('links to the pages that change things', async () => {
    stub = stubFetch(BASE);
    renderPage(<OverviewPage />);

    expect((await screen.findByText('Routes & stores')).getAttribute('href')).toBe('/__mockr/ui/routes');
    expect(screen.getByText('Scenarios & pins').getAttribute('href')).toBe('/__mockr/ui/scenarios');
    expect(screen.getByText('Latency & faults').getAttribute('href')).toBe('/__mockr/ui/settings');
  });

  it('resets the server', async () => {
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
    stub = stubFetch(BASE);

    renderPage(<App pathname="/__mockr/ui/scenarios" />);
    expect(await screen.findByRole('heading', { name: 'Scenarios' })).toBeDefined();
    cleanup();

    renderPage(<App pathname="/__mockr/" />);
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeDefined();
    cleanup();

    // A removed page falls back to the overview rather than rendering nothing.
    renderPage(<App pathname="/__mockr/ui/traffic" />);
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeDefined();
  });

  it('marks the current page in the nav, and lists only the pages that exist', async () => {
    stub = stubFetch(BASE);
    renderPage(<App pathname="/__mockr/ui/routes" />);

    const current = await screen.findByRole('link', { current: 'page' });
    expect(current.getAttribute('href')).toBe('/__mockr/ui/routes');
    const nav = screen.getByRole('navigation', { name: 'Panel pages' });
    expect([...nav.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/__mockr/',
      '/__mockr/ui/routes',
      '/__mockr/ui/scenarios',
      '/__mockr/ui/settings',
    ]);
  });
});
