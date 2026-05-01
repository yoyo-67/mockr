# 021 — Extension: browser-level URL redirect to mockr

**Track:** Extension
**Type:** AFK

## What to build

App-code-free proxy. Today, an app must hardcode `baseURL: 'http://localhost:4000'` (or rely on a build-time env flag) for its API calls to reach mockr. New: the extension installs a redirect rule via `chrome.declarativeNetRequest` so the app's real `baseURL` (e.g., `https://api.real.com`) is rewritten in-flight to the mockr server URL. The app code stays unchanged; mockr receives the rewritten request and falls through to mocks or its existing `proxy` target as usual.

Selected mechanism: **`chrome.declarativeNetRequest`** with **dynamic rules**. Same approach Postman/Requestly use. No automation banner. Declarative — survives reloads, applies to fetch / XHR / worker traffic uniformly.

## Acceptance criteria

### Storage + UI model — profiles + rules

- [ ] Rule object: `{ id: number; source: string; target: string; enabled: boolean }`.
  - `source`: a URL **prefix** the user types verbatim — no `||` urlFilter syntax, no wildcards. Examples: `https://api.real.com`, `https://api.real.com/v1`, `https://api.real.com/legacy/auth`.
  - `target`: a URL **prefix** the user types verbatim. Examples: `http://localhost:4000`, `http://localhost:4000/api`, `http://other.com/v2`.
  - `id`: small integer used as the dNR rule id; reused on edit.
- [ ] **Semantics — prefix replace, tail preserved.** Any request whose URL starts with `source` gets `source` swapped for `target`; everything after the prefix (path tail, query, fragment) is appended to `target` unchanged. Worked examples:
  - `source: https://api.real.com`, `target: http://localhost:4000` → `https://api.real.com/v1/users/42?x=1` becomes `http://localhost:4000/v1/users/42?x=1`.
  - `source: https://api.real.com/v1`, `target: http://localhost:4000/api` → `https://api.real.com/v1/users` becomes `http://localhost:4000/api/users`.
  - `source: https://api.real.com/legacy/auth`, `target: http://other.com/v2` → exact-tail-empty case still works (target stays as-is).
- [ ] **dNR translation (hidden from user).** Each rule expands to:
  ```js
  {
    id, priority: 1,
    condition: {
      regexFilter: '^' + escapeRegex(source) + '(.*)$',
      resourceTypes: ['xmlhttprequest', 'fetch', 'main_frame', 'sub_frame', 'websocket', 'other'],
    },
    action: { type: 'redirect', redirect: { regexSubstitution: target + '\\1' } },
  }
  ```
  Single mode only. No regex / wildcard / mode dropdown in v1. If users hit the limit (path component capture, host extraction), revisit.
- [ ] Profile object: `{ id: string; name: string; rules: Rule[]; appOrigin?: string }`.
  - `name`: user-facing label ("App A", "Internal admin").
  - `appOrigin` (optional): a single origin like `http://localhost:5173`. When the inspected page navigates to this origin, the profile auto-activates. Empty / missing = manual switch only.
- [ ] Top-level store: `{ profiles: Profile[]; activeProfileId: string | null }`.
  - `activeProfileId === null` → dNR rule set is empty, traffic flows to real API normally.
  - At any moment, at most one profile is active. Switching = clear all dNR rules and install the new profile's enabled rules in a single `updateDynamicRules` call.
- [ ] Persisted to `chrome.storage.local.mockrRedirectProfiles`.

### Redirects tab

- [ ] New tab "Redirects" added alongside Recording / Mocked / Sessions in `App.tsx`.
- [ ] Top strip: profile selector dropdown (`Active: [App A ▾] / None`), "+ New profile" button, rename + delete profile actions.
- [ ] When a profile has `appOrigin` set, render a small badge next to its name in the dropdown ("auto on localhost:5173").
- [ ] Rule list scoped to the active profile (or empty state if `activeProfileId === null`).
- [ ] Each row: enabled checkbox, `From` URL prefix input (`source`), `To` URL prefix input (`target`), delete button. Save-on-Enter, explicit Save button when dirty (mirror Mocked tab). Validate both fields are non-empty and parseable URLs before save.
- [ ] "+ Add redirect" pre-fills `To` with current panel `serverUrl`.
- [ ] Profile-edit modal/inline form for `name` and `appOrigin`.
- [ ] Empty state (no profiles): "Redirect API requests from any page to your mockr server. Create a profile per app."
- [ ] "Disable all" button — sets `activeProfileId = null` and clears dNR rules in one click.

### Auto-activate on tab origin

- [ ] On `chrome.devtools.network.onNavigated` (or panel mount), read inspected page origin via `chrome.devtools.inspectedWindow.eval('location.origin')`.
- [ ] If any profile's `appOrigin` matches and `activeProfileId !== thatProfile.id`, auto-switch to it. User's explicit dropdown change always wins for the rest of the session — track a `userOverride: boolean` flag in memory (not persisted) so we don't fight the user.
- [ ] If multiple profiles share the same `appOrigin`, first-by-creation-order wins; surface a warning in the panel.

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
- **Per-tab scoping**: out of scope at the dNR rule level. Profiles + auto-activate-by-origin handles the multi-app case adequately. If users explicitly ask for "this tab only" (e.g., two windows on the same origin doing different things), revisit with `tabIds` via session rules.
- **Stacking profiles**: deferred. Single active profile only. Most teams have one app per session. Add stacking later if asked — will need conflict-resolution UX (which profile's rule wins on overlap).
- **declarativeNetRequest debugging**: `chrome.declarativeNetRequest.getMatchedRules` exists for testing. Add a small "Last 10 redirects" debug strip if junior reports rules not firing.
