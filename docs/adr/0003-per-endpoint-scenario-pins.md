# Per-endpoint request-scenario pins + grouped `/__mockr/`

## Context

A verb spec declares request scenarios inline:

```ts
.get('/api/v1/projects/:projectId/broadcast/history/', {
  scenarios: { empty: { broadcasts: [] } },
  fn: (_req, ctx) => ({ broadcasts: ctx.endpoint(STORE).data }),
})
```

The names are collected across the whole config into **one flat list**, and `POST /__mockr/request-scenario { name }` pins **one** of them server-wide by injecting `x-mockr-scenario` on every request that names no scenario itself.

Three problems surfaced running a real config (a frontend mocker with a chatbot group, a broadcast group, a project group):

1. **One pin at a time.** Pinning `empty` on the broadcast history endpoint means no other endpoint can hold a scenario. Reproducing "history is empty *and* the chatbot is slow" is impossible from the UI.
2. **Names are global, so they collide.** Two groups both wanting `empty` have to disambiguate by hand — `broadcast-history-empty`, `chatbot-empty` — a prefix convention the library forced on the user.
3. **The switcher is a flat wall of buttons.** Every name from every domain in one row, with no indication of which endpoint each belongs to.

## Decision

**Pin per endpoint+verb, keep the global pin as a fallback, and group the `/__mockr/` surface by domain.**

### 1. A pin is keyed by the declaring site

Server state becomes a map keyed `"<VERB> <url pattern>"` → scenario name. Many pins coexist. A name is only meaningful for the verb that declares it, so `empty` on `GET /api/.../history/` and `empty` on `POST /api/chat/` are independent — no prefixes.

```
POST /__mockr/request-scenario { "url": "/api/.../history/", "method": "GET", "name": "empty" }
POST /__mockr/request-scenario { "url": "/api/.../history/", "method": "GET", "name": null }   // clear one
POST /__mockr/request-scenario { "name": "empty" }                                              // global fallback
DELETE /__mockr/request-scenario                                                                // clear every pin
```

`method` may be omitted when exactly one verb on that URL declares scenarios; otherwise the call is a 400 naming the candidates. An unknown URL, or a name that verb does not declare, is a 400 listing what is declared.

### 2. Resolution order, evaluated at dispatch

```
explicit request selector  (x-mockr-scenario header | ?_scenario=)
  → endpoint pin           (this url+verb)
  → global pin             (POST /__mockr/request-scenario { name })
  → none                   (req.scenario undefined, fn runs)
```

The endpoint pin cannot be resolved before routing, so it is applied at dispatch — once the matched endpoint and verb are known — not by mutating request headers up front. The global pin keeps its header-injection behavior, so it still reaches `ctx.forward()` upstream and stays backward compatible.

### 3. Domain grouping

Each endpoint belongs to a group, resolved as:

1. `mockGroup<Endpoints>({ name: 'broadcast' })` — stamps `group` on every def the builder emits.
2. Otherwise derived from the URL: the first path segment that is not `api`, not a version (`v1`), not a param (`:id`), not a wildcard, and not a well-known collection prefix (`projects`). `/api/v1/projects/:projectId/broadcast/history/` → `broadcast`.
3. Otherwise `ungrouped`.

Grouping is presentation and addressing metadata only — it never changes matching or dispatch.

### 4. `/__mockr/` surface

- **Request scenarios** render as one `<details>` section per group, each row = verb + URL + a button per scenario that site declares (`none` plus the declared names), the pinned one marked `active`. Clicking a button pins that endpoint. The global fallback gets its own button row, next to a "Clear all pins" control that hits `DELETE`.
- **Mocked routes** are grouped by the same domains.
- **`GET /__mockr/state`** returns the machine-readable view — active config scenario, global pin, and every scenario site with its group, declared names, and current pin — so tests and scripts read state without scraping HTML.

## Consequences

- Scenario names no longer need prefixes; existing prefixed names keep working.
- `POST /__mockr/request-scenario { name }` keeps its meaning (global fallback), so 0.4.x consumers are unaffected.
- `mockGroup()` gains an optional options argument; calling it with no arguments is unchanged.
- The landing page keeps buttons, but each one now carries `data-scenario-url` / `data-scenario-method` / `data-scenario-name` instead of a single `data-request-scenario`, so anything asserting on that markup must be updated.
