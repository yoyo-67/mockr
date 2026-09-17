/**
 * Which hosts may run mocks.
 *
 * A service worker outlives the page that registered it and keeps answering
 * after a deploy, so keeping the install call out of the production bundle is
 * not enough on its own: the console client and the worker each check the host
 * they are actually running on, and refuse anywhere else.
 *
 * Patterns are exact hostnames, or `*.suffix` for "any host under this
 * suffix" — never a bare substring, so an attacker-controlled
 * `dev.example.com.attacker.test` cannot match `*.dev.example.com`.
 */

/** Allowed with no configuration: a developer's own machine. */
export const LOCAL_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]', '::1', '*.local', '*.localhost'];

export function isHostAllowed(hostname: string, patterns: readonly string[]): boolean {
  const host = hostname.toLowerCase();

  return patterns.some((raw) => {
    const pattern = raw.toLowerCase();
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // keeps the dot: '.dev.example.com'

      return host.endsWith(suffix) && host.length > suffix.length;
    }

    return host === pattern;
  });
}
