/**
 * The panel's page list and its HTML shell — the parts with no node in them.
 *
 * Kept apart from `shell.ts` so a service worker can serve the same documents:
 * that module reads the built assets off disk, which a worker cannot do.
 */

export interface UiPage {
  /** Path segment under `/__mockr/ui/`; the overview is the empty string. */
  id: string;
  title: string;
}

export const UI_PAGES: UiPage[] = [
  { id: '', title: 'Overview' },
  { id: 'routes', title: 'Routes' },
  { id: 'scenarios', title: 'Scenarios' },
  { id: 'settings', title: 'Settings' },
];

export function findUiPage(id: string): UiPage | undefined {
  return UI_PAGES.find((page) => page.id === id);
}

/**
 * The shell. Carries the page title (so a tab is readable before the bundle
 * runs) and a dark/light background matching the app, so the first paint is not
 * a white flash on a dark theme.
 */
export function renderShell(page: UiPage): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>mockr — ${page.title}</title>
<link rel="stylesheet" href="/__mockr/ui/app.css">
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; background: #f6f7f9; }
  @media (prefers-color-scheme: dark) { html, body { background: #0f1115; } }
</style>
</head>
<body>
<div id="root"></div>
<script type="module" src="/__mockr/ui/app.js"></script>
</body>
</html>
`;
}
