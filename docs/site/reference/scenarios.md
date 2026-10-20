# Scenarios reference

Named server states. Useful for demos, e2e tests, and reproducing edge cases.

## Per-endpoint scenarios

A verb spec can carry named alternates next to its `fn`. Each is a full handler with the same `(req, ctx)` signature and return rules:

```ts
mockGroup<Endpoints>()
  .get('/api/users', {
    scenarios: {
      empty: () => [],
      boom:  (_req, ctx) => ctx.error(503, 'service down'),
    },
    fn: (_req, ctx) => ctx.endpoint('/internal/users').data,
  })
  .done();
```

mockr picks one per request from the `x-mockr-scenario` header or the `?_scenario=<name>` query param; with neither (or an unknown name) it falls back to `fn`.

```http
GET /api/users                         # → fn (baseline)
GET /api/users?_scenario=empty         # → []
GET /api/users   x-mockr-scenario: boom # → 503
```

Because the selector rides on the request, a Cypress / Playwright test can flip one endpoint per call — no server state to set or unwind. Different endpoints stay independent.

Names are scoped to the verb that declares them, so two groups can both call a scenario `empty` without prefixing anything.

## Pinning a scenario per endpoint

For clicking around by hand, pin a scenario to one endpoint and every request to it serves that scenario — as long as the request names none itself. Pins are independent, so several endpoints can each hold one at the same time:

```http
POST /__mockr/request-scenario   { "url": "/api/users", "method": "GET", "name": "empty" }
POST /__mockr/request-scenario   { "url": "/api/users", "method": "GET", "name": null }   # clear that one
DELETE /__mockr/request-scenario                                                          # clear every pin
```

`method` may be omitted when exactly one verb on that URL declares scenarios. `POST /__mockr/request-scenario { "name": "empty" }` (no URL) still sets a **global fallback**, used only by endpoints holding no pin of their own.

Resolution order per request:

```
x-mockr-scenario header | ?_scenario=   →   that endpoint's pin   →   global fallback   →   fn
```

`GET /__mockr/state` returns the same view as JSON — every declaring site with its group, declared names, and current pin — for scripts and tests:

```json
{
  "activeScenario": null,
  "requestScenario": {
    "global": null,
    "endpoints": [
      { "group": "users", "url": "/api/users", "method": "GET", "names": ["empty", "boom"], "pinned": "empty" }
    ]
  }
}
```

`/__mockr/` renders the same thing as a switcher: one collapsible section per domain, and one row of scenario buttons per endpoint (`none` plus its declared names, the pinned one highlighted). A domain comes from `mockGroup({ name: 'users' })` when given, otherwise it is derived from the URL (`/api/v1/projects/:projectId/broadcast/history/` → `broadcast`).

`server.reset()` drops every pin.

## Config-level scenarios

The config-level `scenarios` map mutates the *whole server* by name — patch stores, swap handlers, take a route down:

```ts
await mockr({
  groups: [mocks],
  scenarios: {
    empty: (s) => { s.endpoint('/api/users').clear(); },
    crowded: (s) => {
      const users = s.endpoint('/api/users');
      users.insert({ name: 'Bob' });
      users.insert({ name: 'Carol' });
    },
    down: (s) => {
      s.endpoint('/api/users').handler = () => ({
        status: 503, body: { error: 'service down' },
      });
    },
  },
});
```

Each scenario is `(server: MockrServer) => void | Promise<void>`. It runs against a freshly-`reset()` server, so changes don't leak between switches.

## Switch

```ts
await server.scenario('empty');     // programmatic
await server.scenario(null);        // back to baseline
```

```http
POST /__mockr/scenario   { "name": "down" }
GET  /__mockr/scenario                          # current name or null
```

The HTTP control surface lets a Cypress / Playwright test flip scenarios per spec without restarting mockr.

## Temporary scenarios

To override a response without editing any file — from an agent, a script, or by hand — create a
[temporary scenario](/reference/temp-scenarios) at runtime:

```bash
curl -X POST http://localhost:4000/__mockr/temp-scenarios -H 'Content-Type: application/json' \
  -d '{"name":"no users","source":"agent","match":{"method":"GET","path":"/api/users"},"response":{"status":200,"body":[]}}'
```

It answers that method + path ahead of every endpoint until you disable or delete it, survives a
restart, and is listed on the Scenarios page with an on/off switch.

## Reset semantics

`server.reset()` (or switching to a different scenario) restores every endpoint's baseline via deep copy. `dataFile` endpoints reset to **the latest file content**, not the original — so editing the JSON between switches sticks.
