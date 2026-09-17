// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { mountMockrWidget } from '../src/browser/widget.js';
import type { MockrConsole, MockrStatus } from '../src/browser/client.js';

function fakeConsole(status: Partial<MockrStatus> = {}) {
  const calls: string[] = [];
  const state: MockrStatus = {
    on: false,
    host: 'dev04.dev.example.com',
    allowed: true,
    groups: null,
    panel: '/__mockr/',
    worker: '/mockr-sw.js',
    ...status,
  };

  const console: MockrConsole = {
    on: async (options) => {
      calls.push(options?.groups ? `on:${options.groups.join(',')}` : 'on');
    },
    off: async () => {
      calls.push('off');
    },
    status: () => state,
    panel: () => {
      calls.push('panel');
    },
  };

  return { console, calls };
}

const shadowOf = () => document.querySelector('[data-mockr-widget]')!.shadowRoot!;

const click = (root: ShadowRoot, text: string) => {
  const target = [...root.querySelectorAll('button, a')].find(
    (element) => element.textContent?.toLowerCase().includes(text.toLowerCase()),
  );
  if (!target) throw new Error(`no control matching "${text}" in: ${root.textContent}`);
  (target as HTMLElement).click();
};

/**
 * The in-page switch, for the times a devtools console is not where someone
 * wants to work. The panel itself can't turn mocks on — with no worker there
 * is no panel — so the toggle has to live in the app.
 */
describe('mockr widget', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('mounts a badge that says mocks are off', () => {
    const { console } = fakeConsole({ on: false });

    mountMockrWidget(console, document);

    expect(shadowOf().textContent?.toLowerCase()).toContain('off');
  });

  it('keeps its own styles out of the app', () => {
    const { console } = fakeConsole();

    mountMockrWidget(console, document);

    // A shadow root: the host app's CSS can't reach in, and the widget's can't
    // leak out onto the app being reviewed.
    expect(document.querySelector('[data-mockr-widget]')?.shadowRoot).toBeTruthy();
  });

  it('turns mocks on when clicked', () => {
    const { console, calls } = fakeConsole({ on: false });
    mountMockrWidget(console, document);

    click(shadowOf(), 'turn on');

    expect(calls).toEqual(['on']);
  });

  it('turns mocks off again when already on', () => {
    const { console, calls } = fakeConsole({ on: true });
    mountMockrWidget(console, document);

    click(shadowOf(), 'turn off');

    expect(calls).toEqual(['off']);
  });

  it('opens the panel when mocks are on', () => {
    const { console, calls } = fakeConsole({ on: true });
    mountMockrWidget(console, document);

    click(shadowOf(), 'panel');

    expect(calls).toEqual(['panel']);
  });

  it('says which groups are on, when only some are', () => {
    const { console } = fakeConsole({ on: true, groups: ['broadcast', 'project'] });

    mountMockrWidget(console, document);

    expect(shadowOf().textContent).toContain('broadcast');
    expect(shadowOf().textContent).toContain('project');
  });

  it('mounts nothing when there is no console — the host is not allowed', () => {
    mountMockrWidget(null, document);

    expect(document.querySelector('[data-mockr-widget]')).toBeNull();
  });

  it('mounts once, however many times it is called', () => {
    const { console } = fakeConsole();

    mountMockrWidget(console, document);
    mountMockrWidget(console, document);

    expect(document.querySelectorAll('[data-mockr-widget]')).toHaveLength(1);
  });
});
