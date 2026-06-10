/**
 * Debug-mode diagnostics (`debug` — on by default). When a request ends in a
 * non-2xx outcome, mockr returns a JSON diagnostic of WHAT happened (mock /
 * forward / proxy / 404) and WHERE it went — facts only, no guessing at the
 * upstream's reason. Set `debug: false` to pass responses through untouched.
 */

export interface DebugInfo {
  status: number;
  /** mock = a mock handler; fwd = handler `ctx.forward()`; proxy = passthrough; 404 = nothing matched. */
  source: 'mock' | 'fwd' | 'proxy' | '404';
  method: string;
  url: string;
  /** Upstream URL hit, when forwarded/proxied. */
  forwardedTo: string | null;
  /** Upstream status, when forwarded/proxied. */
  upstreamStatus: number | null;
  /** Names of headers mockr injected into the upstream request (e.g. `Cookie`). */
  injectedHeaders: string[];
  /** Short preview of the response body that would have been sent. */
  bodyPreview: string;
}

/** Standard reason phrase for common statuses — factual, from the HTTP spec. */
const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 422: 'Unprocessable Entity',
  429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway',
  503: 'Service Unavailable', 504: 'Gateway Timeout',
};

function withReason(status: number): string {
  const text = STATUS_TEXT[status];
  return text ? `${status} ${text}` : String(status);
}

/**
 * A factual statement of what happened — no speculation about the upstream's
 * intent. Just: which path served it, where it went, what came back.
 */
export function whyHint(info: DebugInfo): string {
  if (info.source === '404') {
    return info.forwardedTo
      ? `No mock route matched; proxied to ${info.forwardedTo}, which returned ${withReason(info.status)}.`
      : 'No mock route matched and no proxy is configured.';
  }
  if (info.source === 'fwd' || info.source === 'proxy') {
    const verb = info.source === 'fwd' ? 'forwarded' : 'proxied';
    return `Request was ${verb} to ${info.forwardedTo}; upstream returned ${withReason(info.status)}.`;
  }
  return `A mock handler returned ${withReason(info.status)}.`;
}

/** JSON diagnostic returned to every client. */
export function renderDebugJson(info: DebugInfo): Record<string, unknown> {
  return {
    mockr_debug: true,
    status: info.status,
    source: info.source,
    method: info.method,
    url: info.url,
    forwardedTo: info.forwardedTo,
    upstreamStatus: info.upstreamStatus,
    injectedHeaders: info.injectedHeaders,
    why: whyHint(info),
    bodyPreview: info.bodyPreview,
  };
}
