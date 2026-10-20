// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { ScenariosPage } from '../../src/ui/app/pages/ScenariosPage.js';
import { renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const STATE = {
  scenarios: ['empty', 'crowded'],
  activeScenario: 'crowded',
  requestScenario: {
    global: null,
    endpoints: [
      { group: 'users', url: '/api/users', method: 'GET', names: ['empty', 'down'], pinned: 'empty' },
      { group: 'chat', url: '/api/chat/messages/', method: 'GET', names: ['empty'], pinned: null },
    ],
  },
};

const NO_TEMP = { '/__mockr/temp-scenarios': { file: null, scenarios: [] } };

describe('Scenarios page', () => {
  it('renders the config switcher with the active scenario marked', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE });
    renderPage(<ScenariosPage />);

    expect(await screen.findByText('Config scenarios (2)')).toBeDefined();
    expect(screen.getByTitle('Apply config scenario crowded').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTitle('Apply config scenario empty').getAttribute('aria-pressed')).toBe('false');
  });

  it('switches a config scenario', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE, 'POST /__mockr/scenario': { scenario: 'empty' } });
    renderPage(<ScenariosPage />);
    await screen.findByText('Config scenarios (2)');

    fireEvent.click(screen.getByTitle('Apply config scenario empty'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'POST', path: '/__mockr/scenario', body: { name: 'empty' } }),
      );
    });
  });

  it('sections request scenarios by group and counts the pins', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE });
    renderPage(<ScenariosPage />);

    expect(await screen.findByText('Request scenarios (2 endpoints, 1 pinned)')).toBeDefined();
    const sections = screen.getAllByRole('group').map((section) => section.textContent);
    expect(sections[0]).toContain('users');
    expect(sections[1]).toContain('chat');
    expect(screen.getByText('1 pinned')).toBeDefined();
  });

  it('pins one endpoint to a scenario of its own', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE, 'POST /__mockr/request-scenario': { requestScenario: 'down' } });
    renderPage(<ScenariosPage />);
    await screen.findByText('/api/users');

    fireEvent.click(screen.getByTitle('Pin down on GET /api/users'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/__mockr/request-scenario',
          body: { url: '/api/users', method: 'GET', name: 'down' },
        }),
      );
    });
  });

  it('clears one endpoint pin with its none button', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE, 'POST /__mockr/request-scenario': { requestScenario: null } });
    renderPage(<ScenariosPage />);
    await screen.findByText('/api/users');

    fireEvent.click(screen.getByTitle('Clear pin on GET /api/users'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/__mockr/request-scenario',
          body: { url: '/api/users', method: 'GET', name: null },
        }),
      );
    });
  });

  it('clears every pin at once', async () => {
    stub = stubFetch({
      ...NO_TEMP, '/__mockr/state': STATE, 'DELETE /__mockr/request-scenario': { requestScenario: null } });
    renderPage(<ScenariosPage />);
    await screen.findByText('Clear all pins');

    fireEvent.click(screen.getByText('Clear all pins'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: '/__mockr/request-scenario' }),
      );
    });
  });

  it('explains itself when nothing declares scenarios', async () => {
    stub = stubFetch({
      ...NO_TEMP,
      '/__mockr/state': { scenarios: [], activeScenario: null, requestScenario: { global: null, endpoints: [] } },
    });
    renderPage(<ScenariosPage />);

    expect(await screen.findByText(/No scenarios configured/)).toBeDefined();
    expect(screen.getByText(/No endpoint declares request scenarios/)).toBeDefined();
  });
});
