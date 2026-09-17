# ADR-0006 — Browser runtime: mocks served by a service worker

**Status:** accepted
**Supersedes:** nothing. Complements ADR-0004/0005 (the control panel), which the browser runtime serves as-is.

## Context

mockr was a node server. Everyone who wanted to see mock data had to run it,
which ruled out the people who most often need to look at an unfinished
feature: a designer, a PM, a reviewer opening a deployed dev build. It also
meant a second process to keep alive during ordinary frontend work.

The alternative to a local process is a hosted one, and that was tried first:
a mock server on its own hostname, proxying to a dev environment. It works, but
it needs a deployment, an ingress, an identity provider willing to redirect to
the new hostname, and it hands everyone one shared set of mock state. The
capability people actually wanted — *let me see this feature with mock data, in
the build that is already deployed, without asking anyone* — does not need a
server at all.

## Decision

Serve the mocks from a **service worker in the viewer's own browser**, opt-in
per browser, with the control panel served by the worker.

- **`createBrowserRuntime(config)`** is the dispatch with no server under it:
  `handle(Request) → Response | null`, where `null` means "not mocked, send it
  to the network". The worker is a `fetch` listener over that; a test calls it
  directly.
- **It reuses the pure halves of the server** — router, store handles, scenario
  registry, request log, CRUD matrix, OpenAPI generator, panel assets — and
  reimplements only the dispatch glue, which was tangled with `node:http` in
  `server.ts`. Two dispatchers is a real drift risk, mitigated by reusing the
  shared constants (`crud-matrix.ts`) and by a control-API contract test written
  against the shapes the panel's own fetch client declares.
- **Endpoint forms that need a filesystem or a socket are refused at
  construction**, not silently skipped: `dataFile`, `file`, `ws`, and RegExp
  urls. `handle.save(path)` throws. Loud beats different.
- **Param'd `.data` stores are partitioned here too** (ADR-0002): one store per
  resolved param-set, `ctx.endpoint()` resolving the partition from the current
  request's params and throwing rather than guessing when it cannot. They were
  refused at first — the refusal was the honest placeholder until the semantics
  were mirrored, because serving one unpartitioned bleeds one param-set's writes
  into another's reads, which is the bug ADR-0002 exists to prevent.
- **`ctx.forward()` is `fetch`.** In a browser the upstream is whatever the app
  would have talked to anyway, so there is no proxy target to configure;
  `/__mockr/target` reports `{ enabled: false, runtime: 'worker' }` and the
  panel says "unmocked → network" rather than claiming a 404.
- **The panel is the same panel.** Its four documents and its bundle are served
  by the worker, and the built assets became one generated, committed module
  (`src/ui/assets/bundle.ts`) holding the JS and CSS as strings — the node
  server serves them with an ETag, the worker where there is no filesystem, and
  one artifact means the two cannot diverge.
- **Opt-in and gated twice.** `mockr.on()` registers the worker; before that
  nothing is intercepted. A service worker outlives the deploy that removed the
  install call, so both halves check the host: the console refuses to install
  outside the allowed hosts *and* unregisters any mockr worker it finds there,
  and the worker registers no `fetch` listener unless its own hostname passes.
  Local hosts are allowed by default; every other host is named explicitly.
- **A viewer's panel choices are remembered** in the Cache API — a worker has no
  `localStorage` — so a reload does not hand back a default they already
  rejected. Following the server, a reset clears stores, delay, faults and pins
  but does not re-enable an endpoint the viewer switched off.
- **`mockr.on({ groups })`** narrows what is mocked, carried on the worker's own
  URL (the only channel a worker has before its first fetch) and applied by
  starting every other group disabled, so the panel can still switch them on.
- **Mock files must import `mockGroup` from `@yoyo-org/mockr/browser`.** The
  package root also exports `mockr()`, which imports `node:http`; a browser
  bundle fails on it. A test walks the browser entry's real import graph and
  fails on any `node:` specifier, because unit tests run in node and would
  never notice.

## Consequences

- No local process for the primary flow, and a reviewer needs nothing installed.
- Mocks are per browser. Two people on the same URL see different things, which
  is the point, but it also means nobody can hand someone else a mocked link
  (short of telling them to run `mockr.on()`).
- Two dispatch implementations to keep in step. The contract tests and the
  shared constants are the guard; a third runtime would be the moment to
  extract one.
- The worker is a real deployment artifact: it must be bundled separately and
  served from a path that scopes the whole app.
- Production safety rests on the host allowlist being right. A production
  hostname listed in `hosts` would defeat both gates — hence the wildcard rule
  that `*.dev.example.com` never matches `dev.example.com` itself.
