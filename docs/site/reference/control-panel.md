# Control panel

Every mockr server serves its own UI at **`/__mockr/`**. It is the browser face of the
runtime control APIs — anything you can click, you can also script from a test.

```
http://localhost:3000/__mockr/
```

## Pages

| Page | Path | What it does |
|---|---|---|
| Overview | `/__mockr/` | Route/scenario counts, live delay, fault and proxy state, links to everything else |
| Routes | `/__mockr/ui/routes` | Every endpoint: filter, enable/disable, per-route delay, per-route fault, edit the store |
| Scenarios | `/__mockr/ui/scenarios` | Temporary scenarios (toggle, view body, delete), config scenario switcher, per-endpoint request-scenario pins |
| Settings | `/__mockr/ui/settings` | Global delay, global fault injection, proxy target, reset, clear log |

For sending requests and watching traffic the panel defers to what already exists:
`GET /__mockr/swagger` (Swagger UI over the live export, with "Try it out") for sending, and
`GET /__mockr/requests` / `/__mockr/requests/stream` for the request log — both still fully
supported, and the log is what the browser extension reads.

## How it is built

The panel is a React 19 + Tailwind 4 app bundled into two files mockr serves itself:

```bash
npm run build:ui     # esbuild + tailwind → src/ui/assets/app.{js,css}
npm run dev:ui       # same, in watch mode while editing src/ui/app
npm run build        # build:ui, then tsc, then copy the assets next to dist
```

Those assets are committed, so a linked checkout (running from `src/` through the `development`
export condition) serves a working panel with no build step. React is bundled in rather than
loaded from a CDN, so the panel works offline; assets are gzipped and ETag-revalidated, so a page
navigation costs a 304 rather than a re-download.

Routes and console operations are grouped by the name `mockGroup(name, …)` declared, falling back
to a domain derived from the URL. The same value is the operation's OpenAPI `tag`, so Swagger UI
groups identically.

## Runtime control APIs

These are the routes the UI drives. They mutate live server state, never files on disk.

### Delay

```http
GET    /__mockr/delay                       → { global, endpoints: [{ url, method, delay }] }
PUT    /__mockr/delay   { "value": 300 }    → { global: 300 }
PUT    /__mockr/delay   { "value": { "min": 100, "max": 600 } }
PUT    /__mockr/delay   { "value": null }   → clears
DELETE /__mockr/delay                       → clears
```

The global delay applies to every request that has no per-route delay — proxied and unmatched
ones too — and stands in for the `delay()` middleware. A per-route delay always wins, never
additive (see [ADR-0001](https://github.com/yoyo-67/mockr/blob/main/docs/adr/0001-per-route-delay.md)).
Per-route delay stays at `PUT|DELETE /__mockr/endpoints/<encoded-url>/delay`.

### Fault injection

```http
GET    /__mockr/fault                                        → { global, endpoints: [{ url, fault }] }
PUT    /__mockr/fault   { "rate": 0.25, "status": 503 }      → fails 25% of requests with 503
PUT    /__mockr/fault   { "rate": 1, "body": { "code": "x" } }
DELETE /__mockr/fault

PUT    /__mockr/endpoints/<encoded-url>/fault { "rate": 1 }  → that endpoint only
DELETE /__mockr/endpoints/<encoded-url>/fault
```

A fired fault responds before any handler runs, after the delay (slow, then broken), and carries
`X-Mockr-Fault: injected`. `rate` is `0..1`, `status` defaults to `500`, `body` defaults to
`{ error: 'Injected fault' }`. A per-endpoint fault wins over the global one.

### Request log

```http
GET    /__mockr/requests?limit=50   → { capacity, entries: [...] }   (newest first)
GET    /__mockr/requests/stream     → text/event-stream, one `data:` frame per request
DELETE /__mockr/requests            → clears
```

Each entry carries `method`, `path`, `query`, `status`, `durationMs`, `delayMs`, `source`
(`mock` / `proxy` / `fwd` / `fault` / `404`), the matched `endpoint`, and capped request/response
bodies. The buffer holds the last 200 requests. Control routes are never logged.

### Store editing

```http
GET /__mockr/endpoints/<encoded-url>/data                     → { url, kind, data }
PUT /__mockr/endpoints/<encoded-url>/data { "data": [ ... ] } → replaces the store
```

`kind` is `list`, `record`, `static` or `partitioned`. A list store takes an array, a record store
an object; partitioned stores (one per resolved path-param set) are read-only here.

### Proxy target and reset

```http
GET  /__mockr/target                                  → { target, targets, enabled }
PUT  /__mockr/target { "target": "staging" }          → a name from `proxy.targets` or a URL
PUT  /__mockr/target { "target": null }               → disables the proxy
POST /__mockr/reset                                   → same as `server.reset()`
```

`POST /__mockr/reset` restores every store, swapped handler, per-route delay and fault, scenario
pin, and the runtime global delay/fault.

### Temporary scenarios

```http
GET    /__mockr/temp-scenarios        → { file, scenarios: [...] }
POST   /__mockr/temp-scenarios        { "name", "match": { "method", "path" }, "response": { "status", "body" } }
PATCH  /__mockr/temp-scenarios/<id>   { "enabled": false }
DELETE /__mockr/temp-scenarios/<id>
DELETE /__mockr/temp-scenarios
```

Runtime response overrides that win over every endpoint while enabled, persisted to
`.mockr/temp-scenarios.json`, untouched by a reset. See [Temporary scenarios](/reference/temp-scenarios).

### Registry and export

```http
GET /__mockr/endpoints     → registry as JSON (url, verbs, type, enabled, delay, fault, group)
GET /__mockr/openapi.json  → OpenAPI 3.1 export (each operation tagged with its group)
GET /__mockr/swagger       → Swagger UI over that export
GET /__mockr/state         → scenario state
```
