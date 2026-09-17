/**
 * URL string helpers shared by the node server and the browser runtime.
 *
 * Kept apart from `http-utils.ts` deliberately: that module reaches for
 * `node:fs` to stream files, so nothing in a service worker can import it.
 */
/** Raw query string of a request URL, without the leading `?` ('' when none). */
export function getQueryString(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? '' : url.slice(q + 1);
}

export function parseQuery(url: string): Record<string, string | string[]> {
  const idx = url.indexOf('?');
  if (idx === -1) return {};
  const search = new URLSearchParams(url.slice(idx + 1));
  const result: Record<string, string | string[]> = {};
  for (const [key, val] of search) {
    const existing = result[key];
    if (existing === undefined) {
      result[key] = val;
    } else if (Array.isArray(existing)) {
      existing.push(val);
    } else {
      result[key] = [existing, val];
    }
  }
  return result;
}

export function getPath(url: string): string {
  const idx = url.indexOf('?');
  return idx === -1 ? url : url.slice(0, idx);
}
