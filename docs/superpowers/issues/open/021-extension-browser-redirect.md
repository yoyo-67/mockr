# 021 — Extension: browser-level URL redirect to mockr

**Track:** Extension
**Type:** AFK

## What to build

App-code-free proxy. Today, an app must hardcode `baseURL: 'http://localhost:4000'` (or rely on a build-time env flag) for its API calls to reach mockr. New: the extension installs a redirect rule via `chrome.declarativeNetRequest` so the app's real `baseURL` (e.g., `https://api.real.com`) is rewritten in-flight to the mockr server URL. The app code stays unchanged; mockr receives the rewritten request and falls through to mocks or its existing `proxy` target as usual.

Selected mechanism: **`chrome.declarativeNetRequest`** with **dynamic rules**. Same approach Postman/Requestly use. No automation banner. Declarative — survives reloads, applies to fetch / XHR / worker traffic uniformly.

## Acceptance criteria

### Rule shape (storage + UI model)

- [ ] One rule object: `{ id: number; source: string; target: string; enabled: boolean }`.
  - `source`: a URL match pattern accepted by declarativeNetRequest's `urlFilter` (e.g., `||api.real.com/`, `https://api.real.com/v1/*`). Path stripping rules: full match, the redirected request preserves path + query.
  - `target`: mockr base URL (e.g., `http://localhost:4000`). Defaults to the panel's existing `serverUrl` setting on rule creation.
  - `id`: small integer (1..N), used as the declarativeNetRequest rule id; reused on edit.
- [ ] Persisted to `chrome.storage.local.mockrRedirects` as `{ rules: Rule[]; nextId: number }`.

### Redirects tab

- [ ] New tab "Redirects" added alongside Recording / Mocked / Sessions in `App.tsx`.
- [ ] List rows: enabled checkbox, `source` input, `target` input, delete button.
- [ ] "+ Add redirect" pre-fills `target` with current `serverUrl`.
- [ ] Edits debounced — no save-on-blur loss; explicit Save button per row when dirty (mirrors Mocked tab pattern).
- [ ] Empty state hint: "Redirect API requests from any page to your mockr server. The app code stays unchanged."

### declarativeNetRequest wiring

- [ ] On panel mount and on every rule change, push the active rule set via `chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [...prev], addRules: [...next] })`. Disabled rules are removed from the set rather than left dormant.
- [ ] Rule conversion: `{ id, condition: { urlFilter: source, resourceTypes: ['xmlhttprequest', 'main_frame', 'sub_frame', 'fetch'] }, action: { type: 'redirect', redirect: { url: target + '|||PATH|||' } } }` — declarativeNetRequest preserves path + query when target ends without a path. Verify exact behavior in implementation; pick `regexSubstitution` if `urlFilter` mode loses path.
- [ ] On extension uninstall / panel close: dynamic rules persist (Chrome behavior). Add a "Disable all" button that clears them in one click for sanity.

### Manifest

- [ ] Add `"declarativeNetRequest"` and `"declarativeNetRequestWithHostAccess"` to `permissions`.
- [ ] Restore `"host_permissions": ["<all_urls>"]` (was removed in 020). Necessary for redirect rules that touch arbitrary origins.
- [ ] Bump `version` (manifest still on `0.2.0`).

### Docs

- [ ] CONTEXT.md extension section gains a "URL redirect" decision: rule shape, dNR mechanism, hosts trade-off acknowledged.
- [ ] README extension docs: short "Redirect mode" section showing the two-step flow (add rule, reload page, requests now hit mockr).

## Blocked by

Nothing. 017 (groups) is independent.

## Notes

- **CORS**: target `http://localhost:4000` already sends `Access-Control-Allow-*` via `sendCorsJson`. The proxy fall-through path needs to verify it does the same on real-backend responses; if not, junior gets a CORS error and won't link it back to the redirect. Worth a quick test.
- **HTTPS → HTTP localhost**: Chrome treats `localhost` as a secure context, so mixed-content redirect is allowed. No browser warning.
- **Cookies**: cookies marked `Secure; SameSite=None; Domain=api.real.com` will not transmit to `localhost:4000`. Document this gotcha; don't try to rewrite.
- **Hosts blast radius**: 020 narrowed permissions; this widens them again. Acceptable — the feature requires it. Worth noting in the install screen if/when we publish to the Chrome Web Store.
- **Conflicting rules**: declarativeNetRequest applies highest-priority rule first. We default `priority: 1` for all user rules; if two match, we pick first-by-id. If conflict UX becomes a real problem, surface a warning in the panel.
- **Per-tab scoping**: out of scope. Rules apply globally. If users ask for "only this tab", we add `tabIds` later via session rules.
- **declarativeNetRequest debugging**: `chrome.declarativeNetRequest.getMatchedRules` exists for testing. Add a small "Last 10 redirects" debug strip if junior reports rules not firing.
