import { APP_CSS, APP_JS } from '../ui/assets/bundle.js';
import { findUiPage, renderShell } from '../ui/pages.js';
import { renderSwaggerPage } from '../swagger-page.js';

/**
 * The control panel, served by the worker: the four page documents, the bundle
 * they load, and the Swagger page the panel links to.
 *
 * Same paths and same documents as the node server — the panel is a plain fetch
 * client of `/__mockr/*`, so it cannot tell which one answered.
 */

const html = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

/** Returns `null` when the path is not a panel document or asset. */
export function handlePanelRequest(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  if (pathname === '/__mockr' || pathname === '/__mockr/') {
    return html(renderShell(findUiPage('')!));
  }

  if (pathname === '/__mockr/ui/app.js' || pathname === '/__mockr/ui/app.css') {
    const isCss = pathname.endsWith('.css');
    const body = isCss ? APP_CSS : APP_JS;
    if (body === '') {
      return new Response(
        JSON.stringify({ error: 'UI asset is missing — run `npm run build:ui`' }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(body, {
      status: 200,
      headers: {
        'content-type': isCss ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
        // The worker is already the cache: re-serving from memory costs nothing,
        // and a stale bundle after an update is worse than a re-read.
        'cache-control': 'no-store',
      },
    });
  }

  if (pathname === '/__mockr/swagger') {
    return html(renderSwaggerPage());
  }

  if (pathname.startsWith('/__mockr/ui/')) {
    const pageId = pathname.slice('/__mockr/ui/'.length).replace(/\/$/, '');
    const page = findUiPage(pageId);
    if (!page || page.id === '') {
      return new Response(JSON.stringify({ error: `Unknown UI page: ${pageId}` }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }

    return html(renderShell(page));
  }

  return null;
}
