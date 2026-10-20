# Temporary scenarios

A temporary scenario is a response override created **at runtime**, over HTTP, without touching
your mock files. It names one request (method + path pattern) and the response to return. While
it is enabled it answers that request ahead of every endpoint and the proxy; disable or delete it
and the normal behaviour is back. No restart either way.

Built for agents and quick experiments: "make `GET /api/users` return an empty list for a
minute", "make this project 500", and see it, toggle it and remove it in the control panel.

## Create one in one call

```bash
curl -X POST http://localhost:4000/__mockr/temp-scenarios \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "no users",
    "description": "empty state for the onboarding screen",
    "source": "agent",
    "match":    { "method": "GET", "path": "/api/users" },
    "response": { "status": 200, "body": [] }
  }'
```

`201` returns the stored record, including its `id`:

```json
{
  "id": "691786f8",
  "createdAt": "2026-10-20T09:44:15.688Z",
  "name": "no users",
  "description": "empty state for the onboarding screen",
  "source": "agent",
  "enabled": true,
  "match": { "method": "GET", "path": "/api/users" },
  "response": { "status": 200, "body": [] }
}
```

## Shape

| Field | Required | Default | Notes |
|---|---|---|---|
| `name` | yes | | Shown in the panel. |
| `description` | no | | Free text. |
| `source` | no | `"api"` | Who created it — free text, e.g. `"agent"`, `"claude"`, `"qa"`. |
| `enabled` | no | `true` | |
| `match.method` | no | `"GET"` | One of `GET POST PUT PATCH DELETE OPTIONS HEAD`. |
| `match.path` | yes | | Same patterns endpoints use: literal, `:param`, `*` (one segment), `**` (anything). Query string is ignored. Cannot target `/__mockr/*`. |
| `response.status` | no | `200` | `100..599`. |
| `response.body` | no | none | Any JSON value, served as JSON. |
| `response.headers` | no | | String values. |
| `response.delay` | no | | `number` ms or `{ min, max }`, like an endpoint's `delay`. |

`id` and `createdAt` are set by the server. Unknown keys are rejected with a `400` that names the
key, so a typo (`url` instead of `match`) fails loudly instead of creating a scenario that never
matches.

## Endpoints

```http
GET    /__mockr/temp-scenarios          → { file, scenarios: [...] }   (creation order)
POST   /__mockr/temp-scenarios          → 201 created record            body: { name, match, response, ... }
GET    /__mockr/temp-scenarios/:id      → one record
PATCH  /__mockr/temp-scenarios/:id      → updated record                body: any of name, description, source, enabled, match, response
DELETE /__mockr/temp-scenarios/:id      → { deleted: id }
DELETE /__mockr/temp-scenarios          → { cleared: true }             deletes all of them
```

Toggle:

```bash
curl -X PATCH http://localhost:4000/__mockr/temp-scenarios/691786f8 \
  -H 'Content-Type: application/json' -d '{"enabled": false}'
```

`PATCH` replaces `match` and `response` wholesale when given, so `{"response": {"status": 503}}`
leaves no body behind. `id` and `createdAt` cannot be changed.

## Precedence

```
enabled temp scenario (newest matching one)  →  endpoints  →  mem-session replay  →  proxy  →  404
```

- Only **enabled** scenarios whose method equals the request method and whose path pattern
  matches are considered. Among several, the **most recently created** wins.
- A match replaces the endpoint completely: the file-defined endpoint's handler, per-route delay,
  per-route fault and request-scenario pins do not run for that request.
- What still applies, as for any request: `pre`/`post` middleware, the runtime global delay (when
  the scenario sets no `delay` of its own), and the global fault.
- `verify` skips temp responses, since a temp shape is deliberately off-contract.
- Responses carry `X-Mockr-Temp-Scenario: <id>`; the request log records them with
  `source: "temp"` and the console tags them `temp`.
- `POST /__mockr/reset` and config scenario switches do **not** remove temp scenarios; they are a
  record you clear yourself.

## Where they are stored

Every change is written to `.mockr/temp-scenarios.json`, relative to the directory mockr runs in,
and read back on boot, so they survive a restart. mockr also writes `.mockr/.gitignore` (`*`) the
first time, so the file never shows up in `git status` and stays out of your committed mock files.
The startup banner lists what was loaded.

```ts
await mockr({ groups, tempScenariosFile: './tmp/overrides.json' }); // another location
await mockr({ groups, tempScenariosFile: false });                  // memory only
```

An unreadable file is skipped with a warning; an entry that no longer validates is dropped with
a warning naming it.

## Control panel

The Scenarios page (`/__mockr/ui/scenarios`) lists them first, newest on top: name, source,
method + path, status, created-at, an on/off switch, a **Body** button that shows the response
(body, headers, id) and **Delete**. **Refresh** picks up ones an agent created while the page was
open.

## CLI

mockr has no standalone CLI, only flags on your own server file, so there is no command for this:
the HTTP API above is the interface. Any HTTP client works; `curl` is enough.
