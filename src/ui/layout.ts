/**
 * Shared shell for the `/__mockr` UI: one stylesheet, one nav, one tiny client
 * runtime (`window.mockr`) that every page builds on. Pages render a static
 * shell server-side and fill it from the JSON control APIs, so the browser
 * always shows live server state without the page having to be re-rendered.
 */

export interface NavItem {
  href: string;
  label: string;
  /** Page id — matches `PageOptions.active`. */
  id: string;
}

export const NAV: NavItem[] = [
  { id: 'overview', href: '/__mockr/', label: 'Overview' },
  { id: 'routes', href: '/__mockr/ui/routes', label: 'Routes' },
  { id: 'console', href: '/__mockr/ui/console', label: 'Console' },
  { id: 'traffic', href: '/__mockr/ui/traffic', label: 'Traffic' },
  { id: 'scenarios', href: '/__mockr/ui/scenarios', label: 'Scenarios' },
  { id: 'settings', href: '/__mockr/ui/settings', label: 'Settings' },
];

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The five verbs a `data` endpoint serves out of the box. */
const CRUD_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Verb badges for a route row. A full CRUD set collapses to one `CRUD` badge —
 * five badges overrun any sane column and say less than the single word does.
 */
export function renderVerbs(verbs: string[]): string {
  const upper = verbs.map((verb) => verb.toUpperCase());
  const isCrud = CRUD_VERBS.every((verb) => upper.includes(verb)) && upper.length === CRUD_VERBS.length;
  const shown = isCrud ? ['CRUD'] : upper;
  return shown
    .map((verb) => `<span class="verb ${esc(verb.toLowerCase())}" title="${esc(upper.join(', '))}">${esc(verb)}</span>`)
    .join(' ');
}


export interface PageOptions {
  /** Nav id of the current page; also emitted as `data-page` for tests/CSS. */
  active: string;
  title: string;
  /** Short line under the page title. */
  subtitle?: string;
  /** Server-rendered body markup. */
  body: string;
  /** Page script, run as a module-free inline script after the body. */
  script?: string;
}

const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f7f7f8;
  --panel: #fff;
  --border: #e2e2e6;
  --text: #1c1c1f;
  --muted: #6b6b76;
  --accent: #3b5bdb;
  --accent-soft: #e7ecfd;
  --ok: #2b8a3e;
  --warn: #e67700;
  --danger: #c92a2a;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #131316;
    --panel: #1b1b1f;
    --border: #2c2c33;
    --text: #e9e9ee;
    --muted: #9a9aa6;
    --accent: #748ffc;
    --accent-soft: #232a45;
    --ok: #51cf66;
    --warn: #ffa94d;
    --danger: #ff6b6b;
  }
}
* { box-sizing: border-box; }
/* The hidden attribute must win over display rules below (label.field is display:block). */
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.55 system-ui, -apple-system, sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre, .mono { font-family: var(--mono); font-size: 12.5px; }
pre { margin: 0; white-space: pre-wrap; word-break: break-word; }

header.top { position: sticky; top: 0; z-index: 20; background: var(--panel); border-bottom: 1px solid var(--border); }
.top-inner { max-width: 72rem; margin: 0 auto; padding: .6rem 1rem; display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; }
.brand { font-weight: 700; letter-spacing: -.01em; }
.brand span { color: var(--muted); font-weight: 400; margin-left: .4rem; font-size: 12px; }
nav { display: flex; gap: .15rem; flex-wrap: wrap; margin-left: auto; }
.nav-link { padding: .3rem .6rem; border-radius: 6px; color: var(--muted); }
.nav-link:hover { background: var(--accent-soft); text-decoration: none; }
.nav-link.current { background: var(--accent-soft); color: var(--accent); font-weight: 600; }

main { max-width: 72rem; margin: 0 auto; padding: 1.25rem 1rem 4rem; }
h1 { font-size: 1.35rem; margin: 0 0 .15rem; letter-spacing: -.02em; }
h2 { font-size: .95rem; margin: 1.6rem 0 .6rem; }
h3 { font-size: .82rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 .5rem; }
p.sub { color: var(--muted); margin: 0 0 1.25rem; }

.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: .9rem 1rem; }
.grid { display: grid; gap: .75rem; }
.grid.cards { grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); }
.card .label { color: var(--muted); font-size: 12px; }
.card .value { font-size: 1.3rem; font-weight: 650; letter-spacing: -.02em; margin-top: .15rem; }
.card .value small { font-size: 12px; font-weight: 400; color: var(--muted); }

.row { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
.spread { justify-content: space-between; }
.muted { color: var(--muted); }
.right { margin-left: auto; }

button, .btn { font: inherit; font-size: 13px; color: var(--text); background: var(--panel); border: 1px solid var(--border); border-radius: 7px; padding: .3rem .65rem; cursor: pointer; }
button:hover, .btn:hover { border-color: var(--accent); color: var(--accent); text-decoration: none; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
button.primary:hover { filter: brightness(1.08); color: #fff; }
button.danger:hover { border-color: var(--danger); color: var(--danger); }
button.active { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .5; cursor: not-allowed; }

input, select, textarea { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 7px; padding: .3rem .5rem; width: 100%; }
textarea { font-family: var(--mono); font-size: 12.5px; min-height: 8rem; resize: vertical; }
input:focus, select:focus, textarea:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
select { appearance: none; -webkit-appearance: none; padding-right: 1.6rem;
  background-image: linear-gradient(45deg, transparent 50%, var(--muted) 50%), linear-gradient(135deg, var(--muted) 50%, transparent 50%);
  background-position: right .78rem center, right .55rem center; background-size: .3rem .3rem, .3rem .3rem; background-repeat: no-repeat; }
.segmented { display: inline-flex; flex-wrap: wrap; gap: .2rem; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: .15rem; }
.segmented { flex-wrap: nowrap; }
.segmented button { border: 0; background: transparent; border-radius: 6px; padding: .2rem .45rem; white-space: nowrap; font-family: var(--mono); font-size: 11.5px; font-weight: 700; color: var(--muted); }
.segmented button:hover { background: var(--accent-soft); color: var(--accent); }
.segmented button.active { background: var(--accent); color: #fff; }
.picker { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); max-height: 15rem; overflow: auto; }
.picker .option { display: flex; align-items: center; gap: .5rem; padding: .3rem .5rem; cursor: pointer; border-bottom: 1px solid var(--border); }
.picker .option:last-child { border-bottom: 0; }
.picker .option:hover { background: var(--accent-soft); }
.picker .option.active { background: var(--accent-soft); box-shadow: inset 2px 0 0 var(--accent); }
.picker .option .path { overflow-wrap: anywhere; }
label.field { display: block; margin-bottom: .5rem; }
label.field > span { display: block; font-size: 12px; color: var(--muted); margin-bottom: .15rem; }
.inline-field { display: flex; align-items: center; gap: .35rem; }
.inline-field input { width: 6rem; }

table { width: 100%; border-collapse: collapse; table-layout: fixed; }
td.mono, td .mono { overflow-wrap: anywhere; }
th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; padding: .35rem .5rem; border-bottom: 1px solid var(--border); }
td { padding: .38rem .5rem; border-bottom: 1px solid var(--border); vertical-align: middle; }
tr[data-clickable]:hover { background: var(--accent-soft); cursor: pointer; }

.verb { display: inline-block; min-width: 3.2rem; text-align: center; font-family: var(--mono); font-size: 10.5px; font-weight: 700; padding: .1rem .3rem; border-radius: 4px; background: var(--accent-soft); color: var(--accent); }
.verb.post { background: #e6f7ed; color: #2b8a3e; }
.verb.put, .verb.patch { background: #fff4e0; color: #e67700; }
.verb.delete { background: #ffecec; color: #c92a2a; }
.verb.ws { background: #f3e8ff; color: #7048e8; }
.verb.crud { background: #e9f5ff; color: #1971c2; min-width: 4rem; }
@media (prefers-color-scheme: dark) {
  .verb.post { background: #16321f; color: #51cf66; }
  .verb.put, .verb.patch { background: #33280f; color: #ffa94d; }
  .verb.delete { background: #351a1a; color: #ff6b6b; }
  .verb.ws { background: #2a1f42; color: #b197fc; }
  .verb.crud { background: #17293d; color: #4dabf7; }
}
.badge { font-size: 11px; padding: .05rem .4rem; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
.badge.on { color: var(--ok); border-color: var(--ok); }
.badge.off { color: var(--danger); border-color: var(--danger); }
.badge.warn { color: var(--warn); border-color: var(--warn); }
.status-2 { color: var(--ok); } .status-3 { color: var(--accent); } .status-4 { color: var(--warn); } .status-5 { color: var(--danger); }

details { border-top: 1px solid var(--border); }
details:first-of-type { border-top: 0; }
summary { cursor: pointer; padding: .5rem 0; font-weight: 600; }
summary .muted { font-weight: 400; }

.toast-host { position: fixed; right: 1rem; bottom: 1rem; display: flex; flex-direction: column; gap: .4rem; z-index: 50; }
.toast { background: var(--panel); border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 8px; padding: .45rem .7rem; box-shadow: 0 6px 20px rgba(0,0,0,.14); font-size: 13px; }
.toast.error { border-left-color: var(--danger); }
.toast.ok { border-left-color: var(--ok); }

.split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: .75rem; align-items: start; }
.split.wide-left { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); }
@media (max-width: 860px) { .split, .split.wide-left { grid-template-columns: minmax(0, 1fr); } }
.empty { color: var(--muted); padding: 1rem; text-align: center; }
.scrollbox { max-height: 26rem; overflow: auto; }
`;

/**
 * Client runtime shared by every page. Deliberately dependency-free and small:
 * JSON fetch with toasts on failure, escaping, and a couple of formatters.
 */
const RUNTIME = `
window.mockr = (function () {
  function toast(message, kind) {
    var host = document.querySelector('.toast-host');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    host.appendChild(el);
    setTimeout(function () { el.remove(); }, 3200);
  }
  async function api(path, options) {
    var res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, options || {}));
    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    if (!res.ok) {
      var message = data && data.error ? data.error : res.status + ' ' + res.statusText;
      toast(message, 'error');
      throw new Error(message);
    }
    return data;
  }
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function verbClass(verb) { return 'verb ' + String(verb || '').toLowerCase(); }
  var CRUD_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  /** Verb badges, with a full CRUD set collapsed to one badge. See renderVerbs(). */
  function verbBadges(verbs) {
    var upper = (verbs || []).map(function (verb) { return String(verb).toUpperCase(); });
    var isCrud = upper.length === CRUD_VERBS.length && CRUD_VERBS.every(function (verb) { return upper.indexOf(verb) !== -1; });
    var shown = isCrud ? ['CRUD'] : upper;
    return shown.map(function (verb) {
      return '<span class="' + verbClass(verb) + '" title="' + upper.join(', ') + '">' + verb + '</span>';
    }).join(' ');
  }
  function statusClass(status) { return 'status-' + String(status || 0).charAt(0); }
  function pretty(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') { try { return JSON.stringify(JSON.parse(value), null, 2); } catch (e) { return value; } }
    try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
  }
  function describeDelay(delay) {
    if (delay === null || delay === undefined) return '—';
    if (typeof delay === 'number') return delay + 'ms';
    return delay.min + '–' + delay.max + 'ms';
  }
  function copy(text) {
    navigator.clipboard.writeText(text).then(function () { toast('Copied', 'ok'); }, function () { toast('Copy failed', 'error'); });
  }
  return { api: api, toast: toast, esc: esc, verbClass: verbClass, verbBadges: verbBadges, statusClass: statusClass, pretty: pretty, describeDelay: describeDelay, copy: copy };
})();
`;

export function renderPage(opts: PageOptions): string {
  const nav = NAV.map(
    (item) =>
      `<a class="nav-link${item.id === opts.active ? ' current' : ''}" href="${item.href}">${esc(item.label)}</a>`,
  ).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>mockr — ${esc(opts.title)}</title>
<style>${STYLES}</style>
</head>
<body data-page="${esc(opts.active)}">
<header class="top">
  <div class="top-inner">
    <div class="brand">mockr<span>control panel</span></div>
    <nav>
${nav}
    </nav>
  </div>
</header>
<main>
<h1>${esc(opts.title)}</h1>
<p class="sub">${opts.subtitle ? esc(opts.subtitle) : ''}</p>
${opts.body}
</main>
<div class="toast-host"></div>
<script>${RUNTIME}</script>
${opts.script ? `<script>${opts.script}</script>` : ''}
</body>
</html>
`;
}
