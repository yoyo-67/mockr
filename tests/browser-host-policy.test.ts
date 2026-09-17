import { describe, it, expect } from 'vitest';
import { LOCAL_HOSTS, isHostAllowed } from '../src/browser/host-policy.js';

/**
 * The gate that keeps mocks off production. A service worker outlives the page
 * that registered it, so "don't ship the call in the prod bundle" is not enough
 * on its own — both the console client and the worker check the host they are
 * actually running on.
 */
describe('isHostAllowed', () => {
  it('allows local development hosts out of the box', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(isHostAllowed(host, LOCAL_HOSTS)).toBe(true);
    }
  });

  it('refuses any other host when only the defaults are allowed', () => {
    expect(isHostAllowed('app.example.com', LOCAL_HOSTS)).toBe(false);
  });

  it('allows a host named exactly', () => {
    expect(isHostAllowed('dev04.dev.example.com', ['dev04.dev.example.com'])).toBe(true);
  });

  it('allows a subdomain wildcard, and only under that suffix', () => {
    expect(isHostAllowed('dev04.dev.example.com', ['*.dev.example.com'])).toBe(true);
    expect(isHostAllowed('app.example.com', ['*.dev.example.com'])).toBe(false);
  });

  it('does not let a wildcard match the bare suffix itself', () => {
    // `*.dev.example.com` allowing `dev.example.com` would be a surprise — the
    // pattern says "a host under it", and that is how a prod host sneaks in.
    expect(isHostAllowed('dev.example.com', ['*.dev.example.com'])).toBe(false);
  });

  it('ignores case, the way hostnames do', () => {
    expect(isHostAllowed('DEV04.dev.example.com', ['*.dev.example.com'])).toBe(true);
  });

  it('refuses a lookalike host that only ends with an allowed name', () => {
    expect(isHostAllowed('evil-dev.example.com.attacker.test', ['*.dev.example.com'])).toBe(false);
    expect(isHostAllowed('notlocalhost', ['localhost'])).toBe(false);
  });

  it('refuses everything when no pattern is allowed', () => {
    expect(isHostAllowed('localhost', [])).toBe(false);
  });
});
