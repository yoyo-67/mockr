import { describe, it, expect } from 'vitest';
import {
  ruleToDnr,
  activeRules,
  isValidUrl,
  makeEmptyStore,
  type Rule,
  type RedirectStore,
} from '../chrome-extension/shared/redirect-rules.js';

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 1,
  source: 'https://api.real.com',
  target: 'http://localhost:4000',
  enabled: true,
  ...over,
});

describe('redirect-rules — ruleToDnr', () => {
  it('produces dnr rule with prefix-replace regex and capture-group substitution', () => {
    const r = ruleToDnr(rule());
    expect(r.id).toBe(1);
    expect(r.priority).toBe(1);
    expect(r.condition.regexFilter).toBe('^https://api\\.real\\.com(.*)$');
    expect(r.action.type).toBe('redirect');
    expect((r.action as { redirect: { regexSubstitution: string } }).redirect.regexSubstitution)
      .toBe('http://localhost:4000\\1');
  });

  it('lists resourceTypes explicitly so address-bar nav and iframes are covered', () => {
    const r = ruleToDnr(rule());
    expect(r.condition.resourceTypes).toEqual(
      expect.arrayContaining(['main_frame', 'sub_frame', 'xmlhttprequest']),
    );
  });

  it('escapes regex meta-chars in source', () => {
    const r = ruleToDnr(rule({ source: 'https://api.real.com/v1+legacy?x=1' }));
    expect(r.condition.regexFilter).toBe(
      '^https://api\\.real\\.com/v1\\+legacy\\?x=1(.*)$',
    );
  });

  it('regex matches request URL and tail captures path+query+fragment', () => {
    const r = ruleToDnr(rule());
    const re = new RegExp(r.condition.regexFilter!);
    const m = 'https://api.real.com/v1/users/42?x=1#frag'.match(re);
    expect(m?.[1]).toBe('/v1/users/42?x=1#frag');
  });

  it('regex does not match unrelated origin', () => {
    const r = ruleToDnr(rule());
    const re = new RegExp(r.condition.regexFilter!);
    expect(re.test('https://api.other.com/v1/users')).toBe(false);
  });

  // Simulate dNR's regexSubstitution (\1) using JS replace ($1).
  const jsSub = (s: string) => s.replace(/\\(\d)/g, '$$$1');

  it('substitution replaces source with target preserving tail', () => {
    const r = ruleToDnr(rule({
      source: 'https://api.real.com/v1',
      target: 'http://localhost:4000/api',
    }));
    const re = new RegExp(r.condition.regexFilter!);
    const sub = jsSub((r.action as { redirect: { regexSubstitution: string } }).redirect.regexSubstitution);
    expect('https://api.real.com/v1/users'.replace(re, sub)).toBe('http://localhost:4000/api/users');
  });

  it('exact-tail-empty case keeps target as-is', () => {
    const r = ruleToDnr(rule({
      source: 'https://api.real.com/legacy/auth',
      target: 'http://other.com/v2',
    }));
    const re = new RegExp(r.condition.regexFilter!);
    const sub = jsSub((r.action as { redirect: { regexSubstitution: string } }).redirect.regexSubstitution);
    expect('https://api.real.com/legacy/auth'.replace(re, sub)).toBe('http://other.com/v2');
  });
});

describe('redirect-rules — activeRules', () => {
  const store = (): RedirectStore => ({
    profiles: [
      {
        id: 'p1',
        name: 'A',
        rules: [
          rule({ id: 1 }),
          rule({ id: 2, enabled: false }),
          rule({ id: 3, source: '', target: 'http://localhost:4000' }),
          rule({ id: 4, source: 'https://x.com', target: '' }),
          rule({ id: 5, source: 'https://y.com', target: 'http://localhost:4000' }),
        ],
      },
      { id: 'p2', name: 'B', rules: [rule({ id: 99 })] },
    ],
    activeProfileId: 'p1',
    nextRuleId: 100,
  });

  it('returns only enabled rules with non-empty source+target from active profile', () => {
    const out = activeRules(store());
    expect(out.map(r => r.id)).toEqual([1, 5]);
  });

  it('returns empty when activeProfileId is null', () => {
    const s = store();
    s.activeProfileId = null;
    expect(activeRules(s)).toEqual([]);
  });

  it('returns empty when activeProfileId points to missing profile', () => {
    const s = store();
    s.activeProfileId = 'ghost';
    expect(activeRules(s)).toEqual([]);
  });
});

describe('redirect-rules — isValidUrl', () => {
  it('accepts http/https URLs', () => {
    expect(isValidUrl('http://localhost:4000')).toBe(true);
    expect(isValidUrl('https://api.real.com/v1')).toBe(true);
  });
  it('rejects bare hostnames and empty strings', () => {
    expect(isValidUrl('')).toBe(false);
    expect(isValidUrl('api.real.com')).toBe(false);
    expect(isValidUrl('not a url')).toBe(false);
  });
});

describe('redirect-rules — makeEmptyStore', () => {
  it('returns empty defaults', () => {
    expect(makeEmptyStore()).toEqual({ profiles: [], activeProfileId: null, nextRuleId: 1 });
  });
});
