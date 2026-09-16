import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

/**
 * Server half of the control panel: the HTML shell and the two bundled assets
 * the React app is built into. The server renders no UI itself — it hands the
 * browser a root element and the bundle, and every page then reads live state
 * from the JSON control APIs.
 *
 * Assets are built by `npm run build:ui` (esbuild + tailwind) into
 * `src/ui/assets/` and committed, so running mockr straight from source — the
 * `development` export condition — needs no build step either.
 */

export interface UiPage {
  /** Path segment under `/__mockr/ui/`; the overview is the empty string. */
  id: string;
  title: string;
}

export const UI_PAGES: UiPage[] = [
  { id: '', title: 'Overview' },
  { id: 'routes', title: 'Routes' },
  { id: 'console', title: 'Console' },
  { id: 'traffic', title: 'Traffic' },
  { id: 'scenarios', title: 'Scenarios' },
  { id: 'settings', title: 'Settings' },
];

export function findUiPage(id: string): UiPage | undefined {
  return UI_PAGES.find((page) => page.id === id);
}

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'assets');

export interface UiAsset {
  body: Buffer;
  /** Same bytes, gzipped once — the bundle is a few hundred kB of text. */
  gzipped: Buffer;
  contentType: string;
  /** Content hash, so a page nav revalidates to 304 instead of re-downloading. */
  etag: string;
}

/**
 * Built assets, read, hashed and compressed once and then kept: the panel is a
 * long-lived dev server, and every panel page is its own document, so the same
 * bundle is requested on every navigation.
 */
const assetCache = new Map<string, UiAsset>();

export async function readUiAsset(name: 'app.js' | 'app.css'): Promise<UiAsset | null> {
  const cached = assetCache.get(name);
  if (cached) return cached;
  try {
    const body = await readFile(join(ASSETS_DIR, name));
    const asset: UiAsset = {
      body,
      gzipped: gzipSync(body),
      contentType: contentTypeOf(name),
      etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`,
    };
    assetCache.set(name, asset);
    return asset;
  } catch {
    return null;
  }
}

function contentTypeOf(name: string): string {
  return name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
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
