/**
 * Test-only service worker. Reads a single rule from chrome.storage.local
 * (key: "testRule") and installs it via the production ruleToDnr() helper.
 *
 * The Playwright test seeds storage at runtime so each test can vary the
 * source/target without rebuilding the fixture.
 */
import { ruleToDnr, type Rule } from '../../../chrome-extension/shared/redirect-rules.js';

declare const chrome: typeof globalThis extends { chrome: infer C } ? C : any;

async function syncRules() {
  const { testRule } = (await chrome.storage.local.get('testRule')) as { testRule?: Rule };
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r: { id: number }) => r.id);
  const addRules = testRule ? [ruleToDnr(testRule)] : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

chrome.runtime.onInstalled.addListener(() => { void syncRules(); });
chrome.runtime.onStartup.addListener(() => { void syncRules(); });
chrome.storage.onChanged.addListener((changes: Record<string, unknown>, area: string) => {
  if (area === 'local' && 'testRule' in changes) void syncRules();
});

void syncRules();
