# Temporary scenarios: runtime response overrides

## Context

Every way mockr has to change a response lives in code: request scenarios are named alternates on
a verb spec, config scenarios are functions over the server. An agent (or a developer mid-debug)
that wants "`GET /api/users` returns `[]` for a few minutes" has to edit a mock file, possibly
restart, and remember to revert. The user wants to do that without the files, see it in the panel,
and switch it on and off.

## Decision

**A temporary scenario is a flat JSON record — `{ id, name, description?, source, createdAt,
enabled, match: { method, path }, response: { status, body?, headers?, delay? } }` — created over
`/__mockr/temp-scenarios` and checked before endpoint dispatch.**

- **Not a request scenario.** Those are keyed by a declaring verb spec and run a function; a temp
  scenario must work on any path, including ones only the proxy serves, and must be expressible in
  one JSON body. It reuses what fits: the endpoint router (`createMatcher`, so `:param`, `*`, `**`
  behave identically), the delay validator and semantics, the dispatch pipeline (middleware,
  global delay/fault, request log, `X-Mockr-*` headers).
- **Precedence is one rule.** The newest enabled record whose method equals and whose pattern
  matches answers the request, replacing the endpoint entirely (its handler, per-route delay/fault
  and pins do not run). Global delay/fault and middleware still apply, as for any request.
- **A record, not a knob.** Unlike delay/fault/pins, temp scenarios are not cleared by
  `POST /__mockr/reset` or a config scenario switch — they are the thing you toggle, and removing
  them is explicit (`DELETE`).
- **Persisted next to where mockr runs.** Every change is written to `.mockr/temp-scenarios.json`
  (cwd-relative, like the recorder's `sessions/`), read back on boot. mockr drops a
  `.gitignore` containing `*` into `.mockr/`, so the file never reaches the user's committed mock
  files or `git status`. `tempScenariosFile` moves it; `false` keeps it in memory.
- **Strict input.** Unknown keys are a `400` naming the key, so an agent's typo fails instead of
  silently creating a scenario that never matches.

## Considered options

- **Inject a runtime `InternalEndpoint`** — rejected: endpoints carry stores, partitions, pins and
  file-patching behaviour; a temp override needs none of it, and mixing them into the registry
  would make them show up (and be editable) as routes.
- **Clear them on reset** — rejected: reset is "back to baseline"; the user asked for a record they
  toggle, and losing it on every reset would make the panel switch pointless.
- **A CLI subcommand** — mockr has no standalone CLI, only flags on the user's server file; the
  HTTP API is the interface.
