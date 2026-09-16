// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { SettingsPage } from '../../src/ui/app/pages/SettingsPage.js';
import { renderPage, stubFetch, type FetchStub } from './helpers.js';

let stub: FetchStub | null = null;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const BASE = {
  '/__mockr/delay': { global: null, endpoints: [{ url: '/api/todos', method: 'ALL', delay: null }] },
  '/__mockr/fault': { global: null, endpoints: [{ url: '/api/todos', method: 'ALL', fault: null }] },
  '/__mockr/target': { target: 'http://localhost:8080', targets: { staging: 'http://staging.test' }, enabled: true },
};

describe('Settings page', () => {
  it('shows the live delay, fault and proxy state', async () => {
    stub = stubFetch({
      ...BASE,
      '/__mockr/delay': { global: 600, endpoints: [{ url: '/api/todos', method: 'ALL', delay: 250 }] },
      '/__mockr/fault': {
        global: { rate: 0.25, status: 502 },
        endpoints: [{ url: '/api/todos', method: 'ALL', fault: { rate: 1, status: 500 } }],
      },
    });
    renderPage(<SettingsPage />);

    expect(await screen.findByText(/global: 600ms/)).toBeDefined();
    expect(screen.getByText(/per-route: \/api\/todos 250ms/)).toBeDefined();
    expect(screen.getByText(/global: 25% → 502/)).toBeDefined();
    expect(screen.getByText(/target: http:\/\/localhost:8080 · proxy on/)).toBeDefined();
  });

  it('applies a fixed global delay', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/delay': { global: 300 } });
    renderPage(<SettingsPage />);
    await screen.findByText(/global: —/);

    fireEvent.click(screen.getByText('fixed'));
    fireEvent.change(screen.getByDisplayValue('300'), { target: { value: '450' } });
    fireEvent.click(screen.getByTitle('Apply global delay'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/__mockr/delay', body: { value: 450 } }),
      );
    });
  });

  it('applies a jitter window', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/delay': { global: { min: 100, max: 600 } } });
    renderPage(<SettingsPage />);
    await screen.findByText(/global: —/);

    fireEvent.click(screen.getByText('jitter'));
    fireEvent.click(screen.getByTitle('Apply global delay'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/__mockr/delay', body: { value: { min: 100, max: 600 } } }),
      );
    });
  });

  it('applies a latency preset in one click', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/delay': { global: 600 } });
    renderPage(<SettingsPage />);
    await screen.findByText(/global: —/);

    fireEvent.click(screen.getByText('slow 600ms'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/__mockr/delay', body: { value: 600 } }),
      );
    });
  });

  it('sets a global fault, with an optional JSON body', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/fault': { global: { rate: 0.25, status: 500 } } });
    renderPage(<SettingsPage />);
    await screen.findByText(/global: off/);

    fireEvent.change(screen.getByDisplayValue('0.25'), { target: { value: '0.5' } });
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: '{"code":"rate_limited"}' } });
    fireEvent.click(screen.getByTitle('Apply global fault'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/__mockr/fault',
          body: { rate: 0.5, status: 500, body: { code: 'rate_limited' } },
        }),
      );
    });
  });

  it('refuses a fault body that is not JSON', async () => {
    stub = stubFetch({ ...BASE });
    renderPage(<SettingsPage />);
    await screen.findByText(/global: off/);

    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'nope' } });
    fireEvent.click(screen.getByTitle('Apply global fault'));

    expect(await screen.findByText(/not valid JSON/)).toBeDefined();
    expect(stub!.calls.some((call) => call.path === '/__mockr/fault' && call.method === 'PUT')).toBe(false);
  });

  it('switches to a named proxy target', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/target': { target: 'http://staging.test', enabled: true } });
    renderPage(<SettingsPage />);
    await screen.findByText('Named:');

    fireEvent.click(screen.getByTitle('http://staging.test'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/__mockr/target', body: { target: 'staging' } }),
      );
    });
  });

  it('disables the proxy', async () => {
    stub = stubFetch({ ...BASE, 'PUT /__mockr/target': { target: null, enabled: false } });
    renderPage(<SettingsPage />);
    await screen.findByText('Disable proxy');

    fireEvent.click(screen.getByText('Disable proxy'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/__mockr/target', body: { target: null } }),
      );
    });
  });

  it('resets the server and re-reads state', async () => {
    stub = stubFetch({ ...BASE, 'POST /__mockr/reset': { reset: true } });
    renderPage(<SettingsPage />);
    await screen.findByText('Reset server');

    fireEvent.click(screen.getByText('Reset server'));

    await waitFor(() => {
      expect(stub!.calls).toContainEqual(expect.objectContaining({ method: 'POST', path: '/__mockr/reset' }));
    });
    expect(await screen.findByRole('status')).toBeDefined();
  });
});
