export interface Rule {
  id: number;
  source: string;
  target: string;
  enabled: boolean;
}

export interface Profile {
  id: string;
  name: string;
  rules: Rule[];
  appOrigin?: string;
}

export interface RedirectStore {
  profiles: Profile[];
  activeProfileId: string | null;
  nextRuleId: number;
}

export function makeEmptyStore(): RedirectStore {
  return { profiles: [], activeProfileId: null, nextRuleId: 1 };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function ruleToDnr(rule: Rule): chrome.declarativeNetRequest.Rule {
  return {
    id: rule.id,
    priority: 1,
    condition: {
      regexFilter: '^' + escapeRegex(rule.source) + '(.*)$',
    },
    action: {
      type: 'redirect' as chrome.declarativeNetRequest.RuleActionType.REDIRECT,
      redirect: { regexSubstitution: rule.target + '\\1' },
    },
  };
}

export function activeRules(store: RedirectStore): Rule[] {
  if (!store.activeProfileId) return [];
  const profile = store.profiles.find(p => p.id === store.activeProfileId);
  if (!profile) return [];
  return profile.rules.filter(r => r.enabled && r.source && r.target);
}

export function isValidUrl(s: string): boolean {
  try { new URL(s); return true; } catch { return false; }
}
