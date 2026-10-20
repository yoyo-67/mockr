// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { TempScenariosPanel } from '../../src/ui/app/pages/TempScenariosPanel.js';
import { renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const scenario = (over: Record<string, unknown> = {}) => ({
  id: 'abc123',
  name: 'no users',
  description: 'empty list for the onboarding screen',
  source: 'agent',
  createdAt: '2026-10-20T10:00:00.000Z',
  enabled: true,
  match: { method: 'GET', path: '/api/users' },
  response: { status: 200, body: [{ hint: 'shown-in-body' }] },
  ...over,
});

const LIST = {
  file: '/work/.mockr/temp-scenarios.json',
  scenarios: [
    scenario(),
    scenario({
      id: 'def456',
      name: 'users down',
      description: undefined,
      source: 'ui',
      enabled: false,
      match: { method: 'POST', path: '/api/users/:id' },
      response: { status: 503 },
    }),
  ],
};

describe('Temporary scenarios panel', () => {
  it('lists each scenario with match, status, source and enabled state', async () => {
    stub = stubFetch({ '/__mockr/temp-scenarios': LIST });
    renderPage(<TempScenariosPanel />);

    expect(await screen.findByText('Temporary scenarios (2, 1 enabled)')).toBeDefined();
    expect(screen.getByText('/api/users')).toBeDefined();
    expect(screen.getByText('/api/users/:id')).toBeDefined();
    expect(screen.getByText('503')).toBeDefined();
    expect(screen.getByText('agent')).toBeDefined();
    expect(screen.getByText('empty list for the onboarding screen')).toBeDefined();
    expect(screen.getByText('/work/.mockr/temp-scenarios.json')).toBeDefined();
    expect((screen.getByLabelText('Enable no users') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Enable users down') as HTMLInputElement).checked).toBe(false);
  });

  it('lists the newest first', async () => {
    stub = stubFetch({ '/__mockr/temp-scenarios': LIST });
    renderPage(<TempScenariosPanel />);
    await screen.findByText('no users');

    const switches = screen.getAllByRole('switch').map((input) => input.getAttribute('aria-label'));
    expect(switches).toEqual(['Enable users down', 'Enable no users']);
  });

  it('toggles one on and off', async () => {
    stub = stubFetch({
      '/__mockr/temp-scenarios': LIST,
      'PATCH /__mockr/temp-scenarios/def456': scenario({ id: 'def456', enabled: true }),
    });
    renderPage(<TempScenariosPanel />);
    await screen.findByText('users down');

    fireEvent.click(screen.getByLabelText('Enable users down'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PATCH', path: '/__mockr/temp-scenarios/def456', body: { enabled: true } }),
      );
    });
  });

  it('shows the response body on demand', async () => {
    stub = stubFetch({ '/__mockr/temp-scenarios': LIST });
    renderPage(<TempScenariosPanel />);
    await screen.findByText('no users');
    expect(screen.queryByText(/shown-in-body/)).toBeNull();

    fireEvent.click(screen.getByTitle('Show the response of no users'));

    expect(await screen.findByText(/shown-in-body/)).toBeDefined();
  });

  it('deletes one, and all at once', async () => {
    stub = stubFetch({
      '/__mockr/temp-scenarios': LIST,
      'DELETE /__mockr/temp-scenarios/abc123': { deleted: 'abc123' },
      'DELETE /__mockr/temp-scenarios': { cleared: true },
    });
    renderPage(<TempScenariosPanel />);
    await screen.findByText('no users');

    fireEvent.click(screen.getByTitle('Delete no users'));
    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'DELETE', path: '/__mockr/temp-scenarios/abc123' }),
      );
    });

    fireEvent.click(screen.getByText('Delete all'));
    await waitFor(() => {
      expect(stub!.calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/__mockr/temp-scenarios' }));
    });
  });

  it('shows a one-call curl example when there are none', async () => {
    stub = stubFetch({ '/__mockr/temp-scenarios': { file: null, scenarios: [] } });
    renderPage(<TempScenariosPanel />);

    expect(await screen.findByText('Temporary scenarios (0, 0 enabled)')).toBeDefined();
    expect(screen.getByText(/curl -X POST .*\/__mockr\/temp-scenarios/)).toBeDefined();
  });
});
