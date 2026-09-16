# Control panel and runtime control APIs

## Context

`/__mockr/` was a single pure-HTML index: control-API links, the route list, and the scenario
switchers. Everything else about a running server — how slow it is, whether it is failing on
purpose, what it just served, what a store currently holds, where unmocked traffic goes — was
reachable only from code (`server.setEndpointDelay`, `server.reset`, …) or not at all. The
primary persona (junior FE mocking an unfinished backend) hits those questions in the browser,
mid-feature, and had to drop back into the config file and restart to answer them.

## Decision

Split the UI into pages under `/__mockr/`, and back every switch on those pages with a runtime
control route, so the browser and a test drive exactly the same surface.

**Pages.** Overview stays at `/__mockr/`; the rest live at `/__mockr/ui/<page>` (`routes`,
`console`, `traffic`, `scenarios`, `settings`). The `/ui/` prefix keeps HTML pages from ever
colliding with the JSON control API (`/__mockr/endpoints` is data, `/__mockr/ui/routes` is a
page), so new pages can be added without auditing the API namespace. Unknown page → 404 JSON.

**Pages are shells; state comes from the control APIs.** Only the scenario page is rendered from
server state (the scenario set is fixed at boot). Routes, traffic and settings fetch from
`/__mockr/endpoints`, `/__mockr/delay`, `/__mockr/fault`, `/__mockr/target` and
`/__mockr/requests`, so the page never holds a second copy of server state and a reload is never
needed to see the truth. No build step, no framework, no CDN: one inline stylesheet, one small
`window.mockr` runtime, one script per page.

**The console generates its form from `GET /__mockr/openapi.json`** rather than from a UI-side
description of the endpoints. Path params, query params and a sample JSON body all come from the
export the server already produces, so the form cannot drift from the served surface. Sample
generation honours `enum`/`const`/`format` and string/number bounds, so a generated body passes
the endpoint's own zod validation instead of bouncing off it.

**Runtime global delay and fault injection are new state, not config.** Both sit in the server
closure, are set over HTTP, and are cleared by a reset:

- Global delay (`GET|PUT|DELETE /__mockr/delay`) is the controllable twin of the `delay()`
  middleware: it applies to every non-control request, including proxied and 404 ones, and a
  matched per-route delay still wins (ADR-0001's rule, unchanged).
- Fault injection (`GET|PUT|DELETE /__mockr/fault`, and `/__mockr/endpoints/:url/fault`) fires
  *after* the delay and *before* dispatch — slow, then broken, which is the order a real failing
  backend produces. Per-endpoint wins over global, never additive. Responses carry
  `X-Mockr-Fault: injected` for the same reason delayed ones carry `X-Mockr-Delay`.

**The request log is a bounded in-memory ring buffer (200 entries) with an SSE stream.** Entries
are drafted when the request arrives and sealed on response finish, so short-circuited requests
(fault, middleware, proxy) are logged like dispatched ones. Control routes are never logged — the
inspector must not echo its own polling. Bodies are captured but capped at 8 KB.

**`GET /__mockr/endpoints` no longer requires the recorder.** The UI needs the registry whether
or not recording is on, so the listing moved above the recorder gate and gained `verbs`, `delay`,
`fault` and `group`.

## Considered options

- **Keep one page, add tabs client-side** — rejected: no deep links (`/__mockr/ui/traffic` in a
  bug report), and one page's script failing takes the whole panel with it.
- **Ship a framework + build step (React/Vite)** — rejected: mockr is a deliberately lean
  dependency; a control panel is not worth a bundler or a CDN dependency at runtime.
- **Describe the console's fields in the UI itself** — rejected: a second description of the
  served surface, guaranteed to drift from the OpenAPI export.
- **Poll `/__mockr/requests` for the traffic view instead of SSE** — rejected: either laggy or
  chatty, and the poll would need excluding from its own log.
- **Fault injection as config (`errorInjection()` middleware only)** — kept, but not enough: the
  middleware needs a restart to change, which is the thing the panel exists to avoid.
