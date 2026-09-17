/**
 * The app side. Install the console in dev builds only — it is the second gate,
 * not the only one: the console also refuses to install on a host outside
 * `hosts`, and unregisters any mockr worker it finds there.
 */
import { installMockrConsole } from '../../src/browser/index.js';

if (process.env.NODE_ENV !== 'production') {
  installMockrConsole({
    hosts: ['*.dev.example.com'],
    // Also show the little in-page switch, for reviewers who would rather not
    // open devtools. Drop it and `window.mockr` alone is the interface.
    widget: true,
  });
}

// —— the rest is just this example's page ————————————————————————————————————

async function render() {
  const out = document.getElementById('out')!;
  const [todos, projects] = await Promise.all([
    fetch('/api/todos').then((r) => r.json()),
    fetch('/api/projects').then((r) => r.json()),
  ]);
  out.textContent = JSON.stringify({ todos, projects }, null, 2);
}

void render();
