# Browser runtime (service worker)

The same mocks, served by a service worker inside the browser instead of a node
server. Nothing to run locally: a dev build ships the worker, and whoever wants
mock data switches them on in their own browser.

What it is for: a deployed dev or staging build that a designer, PM or reviewer
needs to look at with mock data, without installing node — and for you, when you
would rather not keep a second process alive.

```ts
// mockr-sw.ts — bundled on its own, served from the app root
import { startMockrWorker } from '@yoyo-org/mockr/browser';
import { groups } from './mocks';

startMockrWorker({ groups, hosts: ['*.dev.example.com'] });
```

```ts
// the app, dev builds only
import { installMockrConsole } from '@yoyo-org/mockr/browser';

if (process.env.NODE_ENV !== 'production') {
  installMockrConsole({ hosts: ['*.dev.example.com'], widget: true });
}
```

Then, in the page:

```js
mockr.on()                          // register the worker, reload — mocked
mockr.on({ groups: ['cart'] })      // mock only these; the rest stays real
mockr.status()                      // { on, host, allowed, groups, panel, worker }
mockr.panel()                       // open the control panel
mockr.off()                         // unregister, reload — back to the backend
```

`widget: true` also puts a small switch in the corner of the page, for people
who would rather not open devtools.

See the [runnable example](https://github.com/yoyo-67/mockr/tree/main/examples/13-service-worker).

## Opt-in, per browser

Nothing is intercepted until someone calls `mockr.on()`. There is no worker
registered before that, so a colleague loading the same URL sees the real
backend — mocks are per browser, not per deployment.

`mockr.off()` unregisters, and the app is back on the real backend.

## Keeping it off production

A service worker outlives the deploy that removed the code which registered it,
so "don't ship the install call" is not a gate on its own. There are two:

- **The console** refuses to install on a host outside `hosts` — and while it is
  there, it unregisters any mockr worker still registered on that host, so a
  build promoted from dev to production takes its own mocks away.
- **The worker** checks its own hostname on startup and registers no `fetch`
  listener at all unless it passes. A worker that survives on a host you no
  longer allow serves nothing.

`hosts` accepts exact hostnames and `*.suffix` (any host *under* that suffix —
`*.dev.example.com` does not match `dev.example.com` itself). The local
development hosts (`localhost`, `127.0.0.1`, `[::1]`, `*.local`,
`*.localhost`) are always allowed. Never list a production hostname.

Keep the `installMockrConsole()` call inside your bundler's dev-only branch as
well. That is the cheapest gate, just not a sufficient one.

## The control panel

`/__mockr/` is served by the worker: the same React panel as the node server,
with routes and stores, scenarios and pins, latency and fault injection, the
request log and the OpenAPI/Swagger export. The panel is a plain client of the
`/__mockr/*` control APIs, so it cannot tell which runtime answered — only the
Overview says which one it is, because what happens to an unmocked request
differs.

Whatever a viewer changes there is remembered in their browser (via the Cache
API — a worker has no `localStorage`), so a reload does not undo it. A
`POST /__mockr/reset` clears stores, delay and faults, exactly as on the server.

## What differs from the node server

| | node server | service worker |
|---|---|---|
| Unmocked request | proxied to `proxy.target`, else 404 | goes to the network the app would have used |
| `ctx.forward()` | proxy request from the server | the same request, unmocked, over `fetch` |
| `dataFile`, `file`, `ws` endpoints | supported | refused at construction (no filesystem, no socket) |
| Param'd `.data` stores | one store per resolved param-set | refused at construction (not partitioned yet) |
| `handle.save(path)` | writes the file | throws |
| Store lifetime | the server process | the worker, plus remembered panel choices |
| Request log | every served request | every mocked request (unmocked ones never reach it) |

## Importing mocks

Mock files that the worker bundles must take `mockGroup` from
`@yoyo-org/mockr/browser`:

```ts
import { mockGroup } from '@yoyo-org/mockr/browser';   // ✅
import { mockGroup } from '@yoyo-org/mockr';           // ❌ pulls the node server
```

The package root also exports `mockr()`, which imports `node:http` — a browser
bundle fails on it. The builder itself is the same module either way, so a mock
file importing from `/browser` still runs under the node server.

## Bundling the worker

The worker must be its own bundle, served from a path whose scope covers the
app — the root is the usual choice, since a worker cannot control paths above
itself.

```bash
esbuild mockr-sw.ts --bundle --format=esm --platform=browser \
  --outfile=public/mockr-sw.js
```

Then `installMockrConsole({ workerUrl: '/mockr-sw.js' })` (the default).

## API

| Export | What it is |
|---|---|
| `startMockrWorker(config)` | Worker entry. `{ groups, endpoints, scenarios, hosts, preferences, fetchImpl, self }`. Returns whether it started. |
| `installMockrConsole(options)` | Page entry: exposes `window.mockr`. `{ hosts, workerUrl, globalName, widget }`. Returns the console, or `null` on a host that may not run mocks. |
| `createMockrConsole(deps)` | The console with every dependency injected — for tests. |
| `mountMockrWidget(console, document)` | The in-page switch on its own. |
| `createBrowserRuntime(config)` | The dispatch alone: `handle(Request) → Response | null`, `null` meaning "not mocked". Useful in tests without a worker. |
| `createCachePreferences(caches)` / `createMemoryPreferences()` | Where a viewer's panel choices are remembered. The worker uses the Cache API by default. |
| `isHostAllowed(hostname, patterns)` / `LOCAL_HOSTS` | The host gate, if you want to apply it yourself. |
