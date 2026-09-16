# React + Tailwind control panel

Supersedes the "no framework, no build step, no runtime CDN" decision in
[ADR-0004](./0004-control-panel-and-runtime-control.md). Everything else in ADR-0004 — the page
set, pages-as-shells, runtime control routes, the request log — still holds.

## Context

ADR-0004 built the panel as server-rendered HTML strings with per-page inline scripts. That was
the right first cut: zero dependencies, zero build. Six pages later the cost showed up in the
shape of the code rather than in the bytes: markup assembled by string concatenation, state
tracked in module-level `var`s, event delegation hand-wired per page, and identical widgets
(verb badges, segmented controls, toasts, autosizing textareas) re-implemented per page because
there was no component to share. Two bugs in this work came straight from that shape — a stale
`change` listener that silently never fired, and a `[hidden]` field that stayed visible because
a page's own CSS outranked it.

## Decision

Rewrite the panel as a React 19 + Tailwind 4 app, bundled at build time.

**Bundled, not CDN.** `scripts/build-ui.mjs` runs esbuild over `src/ui/app/main.tsx` and the
tailwind CLI over `src/ui/app/styles.css`, producing `src/ui/assets/app.js` (~267kB minified;
React is in there) and `app.css` (~26kB). The server serves both from
`GET /__mockr/ui/app.{js,css}`. A play-CDN Tailwind plus React UMD script tags would have avoided
the bundler, but the panel would then break offline and on a CDN-blocking network — the panel is
the thing a developer opens *when their setup is already misbehaving*, so it must not depend on
the internet. (`/__mockr/swagger` still uses a CDN; it stays an optional escape hatch, not the
panel.)

**Built assets are committed.** `npm run build` also copies them into `dist/ui/assets`, but the
`development` export condition runs mockr from `src/`, which is how a linked local checkout is
consumed — so the assets have to exist without a build step having been run. Committing a build
artifact is a real cost (it shows up in diffs, it can go stale) and it buys the thing that
matters more: `git clone && npm link` serves a working panel, and the published package needs no
postinstall.

**The server renders only a shell.** `renderShell()` emits a `<title>`, a themed background (no
white flash on a dark theme), `#root`, and the two asset tags. Every panel route serves that same
shell and the bundle picks the page from `location.pathname`, so pages stay real URLs — deep
links, back button, a path pasted into a bug report — with no router dependency.

**Scenario state moved to an API.** The scenarios page was the one server-rendered page, because
the configured scenario names lived only in the server closure. `GET /__mockr/state` now includes
`scenarios`, so every page reads live JSON and none is special.

**Tests changed shape with the code.** HTTP tests now cover the shell, the assets, and the state
API; the page behaviour they used to assert through HTML string matching is covered by jsdom
component tests (`tests/ui/*.test.tsx`) that stub `fetch` and assert the control call each
control makes — closer to what a user does, and they would have caught both bugs above. Unmatched
requests in the stub fail loudly, so a page quietly calling an undeclared endpoint fails the test.

## Considered options

- **Keep the string-rendered panel** — rejected: the widget duplication and hand-wired listeners
  were already producing bugs, and every new page multiplied both.
- **React + Tailwind from a CDN (no bundler)** — rejected: offline and CDN-blocked networks are
  exactly when the panel is needed, and JSX would need an in-browser Babel or a no-JSX style.
- **Preact via `preact/compat`** (~12kB instead of ~140kB) — a reasonable future swap behind the
  same source; React proper was chosen for familiarity, since the bundle is served over
  localhost where 267kB costs nothing perceptible.
- **Build assets on `postinstall`** — rejected: a bundler run on every consumer install, for a
  file the repo can just carry.
- **Plain CSS modules instead of Tailwind** — rejected: the panel is dense, utility-shaped UI, and
  a single `@theme` block already carries the light/dark palette the components share.
