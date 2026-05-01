import { test, expect, chromium, type BrowserContext } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';

// `chrome` is the extension API global injected by Chromium; only referenced
// inside `sw.evaluate(...)` callbacks that run in the service-worker context.
declare const chrome: any;

const here = dirname(fileURLToPath(import.meta.url));
const extPath = resolve(here, 'fixtures/redirect-ext');

interface TargetServer {
  server: Server;
  port: number;
  hits: { url: string; method: string }[];
}

async function startTargetServer(): Promise<TargetServer> {
  const hits: { url: string; method: string }[] = [];
  const server = createServer((req, res) => {
    // Serve a tiny test harness page on /_page; everything else is recorded
    // as an API hit. Page lives on the same origin as the redirect target so
    // fetches don't trip CORS / Private Network Access.
    if (req.url === '/_page') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><meta charset=utf-8><title>t</title>');
      return;
    }
    if (req.url === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }
    hits.push({ url: req.url ?? '', method: req.method ?? '' });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { server, port, hits };
}

async function launchWithExtension(): Promise<{ context: BrowserContext; userDataDir: string }> {
  const userDataDir = mkdtempSync(resolve(tmpdir(), 'mockr-e2e-'));
  // Chromium MV3 service workers won't register under the legacy `--headless`
  // shell. The new headless mode does. Playwright's `headless: true` still
  // defaults to shell in some channels, so pass `--headless=new` explicitly.
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
      '--no-sandbox',
    ],
  });
  return { context, userDataDir };
}

async function getServiceWorker(context: BrowserContext) {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10_000 });
  return sw;
}

test.describe('declarativeNetRequest redirect — end-to-end', () => {
  let target: TargetServer;
  let context: BrowserContext;
  let userDataDir: string;

  test.beforeEach(async () => {
    target = await startTargetServer();
    ({ context, userDataDir } = await launchWithExtension());
  });

  test.afterEach(async () => {
    await context.close();
    await new Promise<void>(r => target.server.close(() => r()));
    rmSync(userDataDir, { recursive: true, force: true });
  });

  test('rewrites request whose URL matches the rule prefix', async () => {
    const sw = await getServiceWorker(context);
    const targetUrl = `http://127.0.0.1:${target.port}`;
    await sw.evaluate(async (rule) => {
      await chrome.storage.local.set({ testRule: rule });
    }, { id: 1, source: 'https://api.test.invalid', target: targetUrl, enabled: true });

    // Wait for rule install. SW is async — poll until dynamic rules has 1 entry.
    await expect.poll(async () =>
      sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length),
      { timeout: 5_000 },
    ).toBe(1);

    const page = await context.newPage();
    await page.goto(`${targetUrl}/_page`);
    const body = await page.evaluate(async () => {
      const r = await fetch('https://api.test.invalid/v1/users/42?x=1');
      return r.json();
    });

    expect(body).toEqual({ ok: true, path: '/v1/users/42?x=1' });
    expect(target.hits).toEqual([{ url: '/v1/users/42?x=1', method: 'GET' }]);
  });

  test('non-matching URL is not redirected', async () => {
    const sw = await getServiceWorker(context);
    const targetUrl = `http://127.0.0.1:${target.port}`;
    await sw.evaluate(async (rule) => {
      await chrome.storage.local.set({ testRule: rule });
    }, { id: 1, source: 'https://api.test.invalid', target: targetUrl, enabled: true });

    await expect.poll(async () =>
      sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length),
      { timeout: 5_000 },
    ).toBe(1);

    const page = await context.newPage();
    await page.goto(`${targetUrl}/_page`);
    const status = await page.evaluate(async () => {
      try {
        await fetch('https://other.invalid/x');
        return 'unexpected-success';
      } catch {
        return 'failed-as-expected';
      }
    });

    expect(status).toBe('failed-as-expected');
    expect(target.hits).toEqual([]);
  });
});
