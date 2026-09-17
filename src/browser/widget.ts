import type { MockrConsole } from './client.js';

/**
 * A small in-page switch, for when a devtools console is not where someone
 * wants to work — a designer or a PM reviewing a deployed build, say.
 *
 * It has to live in the app rather than in the control panel: with no worker
 * registered there is no panel to open, so the thing that turns mocks *on*
 * cannot be served by the worker itself.
 *
 * Rendered into a shadow root with plain DOM — no React, no stylesheet of its
 * own on the page. The app's CSS can't reach in, and nothing here leaks out
 * onto the screen being reviewed.
 */

const HOST_ATTRIBUTE = 'data-mockr-widget';

const CSS = `
  :host { all: initial; }
  .panel {
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: 2147483000;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: #14161c;
    color: #e6e8ee;
    font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  .row { display: flex; align-items: center; gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #5b6170; }
  .dot[data-on='true'] { background: #4ade80; }
  .label { font-weight: 600; letter-spacing: 0.01em; }
  .groups { color: #9aa1b1; max-width: 220px; }
  .actions { display: flex; gap: 6px; }
  button {
    font: inherit;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: #1e2230;
    color: inherit;
    cursor: pointer;
  }
  button:hover { background: #262b3b; }
`;

/**
 * Mounts the widget, or does nothing when there is no console — which is what
 * a host that may not run mocks hands back.
 */
export function mountMockrWidget(mockr: MockrConsole | null, doc: Document): void {
  if (!mockr) return;
  if (doc.querySelector(`[${HOST_ATTRIBUTE}]`)) return;

  const host = doc.createElement('div');
  host.setAttribute(HOST_ATTRIBUTE, '');
  const root = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = CSS;
  root.append(style);

  const panel = doc.createElement('div');
  panel.className = 'panel';
  root.append(panel);

  const render = (): void => {
    const status = mockr.status();
    panel.replaceChildren();

    const row = doc.createElement('div');
    row.className = 'row';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    dot.dataset.on = String(status.on);
    const label = doc.createElement('span');
    label.className = 'label';
    label.textContent = status.on ? 'mocks on' : 'mocks off';
    row.append(dot, label);
    panel.append(row);

    if (status.on && status.groups) {
      const groups = doc.createElement('div');
      groups.className = 'groups';
      groups.textContent = `groups: ${status.groups.join(', ')}`;
      panel.append(groups);
    }

    const actions = doc.createElement('div');
    actions.className = 'actions';

    const toggle = doc.createElement('button');
    toggle.textContent = status.on ? 'Turn off' : 'Turn on';
    // Both paths reload the page, so there is nothing to re-render afterwards;
    // a failure (no service worker here) is worth showing rather than swallowing.
    toggle.addEventListener('click', () => {
      const action = status.on ? mockr.off() : mockr.on();
      void action.catch((error: unknown) => {
        label.textContent = error instanceof Error ? error.message : 'mockr failed';
      });
    });
    actions.append(toggle);

    if (status.on) {
      const panelButton = doc.createElement('button');
      panelButton.textContent = 'Panel';
      panelButton.addEventListener('click', () => mockr.panel());
      actions.append(panelButton);
    }

    panel.append(actions);
  };

  render();
  doc.body.append(host);
}
