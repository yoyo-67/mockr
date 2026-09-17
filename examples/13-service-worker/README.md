# 13 — service worker (no server to run)

Mocks served by a service worker inside the browser, so a deployed dev build can
be reviewed with mock data and nobody has to run node. Opt-in per browser, and
refused outright on hosts you don't name.

```bash
# from the repo root
# `--define` because the app guards the install with process.env.NODE_ENV,
# which a browser does not have — your bundler already does this for you.
npx esbuild examples/13-service-worker/app.ts --bundle --format=esm \
  --platform=browser --define:process.env.NODE_ENV='"development"' \
  --outfile=examples/13-service-worker/dist/app.js
npx esbuild examples/13-service-worker/worker.ts --bundle --format=esm \
  --platform=browser --outfile=examples/13-service-worker/dist/mockr-sw.js
cp examples/13-service-worker/index.html examples/13-service-worker/dist/

node examples/13-service-worker/serve.mjs   # http://localhost:5180
```

The demo server answers `/api/*` itself, so the difference is visible: before
you switch mocks on the page shows `REAL BACKEND: …`, after it shows
`MOCKED: …`.

## Using it

In the page's devtools console:

```js
mockr.on()                        // register the worker, reload — mocked
mockr.on({ groups: ['todos'] })   // mock only these; the rest stays real
mockr.status()                    // { on, host, allowed, groups, panel, worker }
mockr.panel()                     // open the control panel
mockr.off()                       // unregister, reload — back to real
```

Or click the switch in the bottom-right corner (`widget: true`).

The control panel is at **`/__mockr/`**, served by the worker: routes, stores,
scenarios, latency and fault injection, exactly as with the node server. What
you set there is remembered per browser, so a reload doesn't undo it.

(The files import from `../../src/browser/index.js` so they run straight from
this checkout, like every other example. In your own app the specifier is
`@yoyo-org/mockr/browser`.)

## Wiring it into a real app

1. Bundle `worker.ts` as its own file and serve it from the app root
   (`/mockr-sw.js`) — a worker's scope can't be broader than its own path.
2. Call `installMockrConsole({ hosts: [...] })` in the app, inside your
   bundler's dev-only branch.
3. Import `mockGroup` in mock files from `@yoyo-org/mockr/browser`, never from
   the package root: the root pulls the node server into the bundle.

## Production

Two gates, because a service worker outlives the deploy that removed the install
call:

- the console refuses to install on a host outside `hosts` (local hosts are
  always allowed) and unregisters any mockr worker still registered there;
- the worker itself checks its own hostname and registers no `fetch` listener
  unless it passes.

Never put a production hostname in `hosts`.
