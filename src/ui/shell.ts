import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { APP_CSS, APP_JS } from './assets/bundle.js';

export { UI_PAGES, findUiPage, renderShell, type UiPage } from './pages.js';

/**
 * Server half of the control panel: the HTML shell and the two bundled assets
 * the React app is built into. The server renders no UI itself — it hands the
 * browser a root element and the bundle, and every page then reads live state
 * from the JSON control APIs.
 *
 * Assets come from `assets/bundle.ts`, generated and committed by
 * `npm run build:ui`, so both paths work with no build step: the published
 * package, and a linked checkout running from source (the `development`
 * export condition). One committed artifact, so the bytes the worker serves
 * and the bytes the server serves cannot drift.
 */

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
  const text = name === 'app.css' ? APP_CSS : APP_JS;
  if (text === '') return null;
  const body = Buffer.from(text, 'utf-8');
  const asset: UiAsset = {
    body,
    gzipped: gzipSync(body),
    contentType: contentTypeOf(name),
    etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`,
  };
  assetCache.set(name, asset);

  return asset;
}

function contentTypeOf(name: string): string {
  return name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
}
