import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  type Rule,
  type Profile,
  type RedirectStore,
  makeEmptyStore,
  ruleToDnr,
  activeRules,
  isValidUrl,
} from '../../shared/redirect-rules.js';

interface Props {
  defaultTarget: string;
}

const STORAGE_KEY = 'mockrRedirectProfiles';

async function syncDnr(store: RedirectStore): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map(r => r.id);
  const addRules = activeRules(store).map(ruleToDnr);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

function newProfileId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function RedirectsTab({ defaultTarget }: Props) {
  const [store, setStore] = useState<RedirectStore>(makeEmptyStore());
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState('');
  const [editingProfileName, setEditingProfileName] = useState(false);
  const [editingAppOrigin, setEditingAppOrigin] = useState(false);
  const userOverrideRef = useRef(false);

  useEffect(() => {
    chrome.storage.local.get(STORAGE_KEY, (r: Record<string, RedirectStore>) => {
      const stored = (r[STORAGE_KEY] ?? makeEmptyStore()) as RedirectStore;
      setStore(stored);
      setLoaded(true);
      // Reconcile dNR with the persisted store on mount. Dynamic rules
      // normally survive across sessions, but extension reloads / installs
      // can leave storage and dNR out of sync — re-push the active set.
      syncDnr(stored).catch(err => setStatus(`dNR sync error: ${(err as Error).message}`));
    });
  }, []);

  const persist = useCallback((next: RedirectStore) => {
    setStore(next);
    chrome.storage.local.set({ [STORAGE_KEY]: next });
    syncDnr(next).catch(err => setStatus(`dNR sync error: ${(err as Error).message}`));
  }, []);

  // Auto-activate by inspected tab origin
  useEffect(() => {
    if (!loaded) return;
    const onNavigated = () => {
      if (userOverrideRef.current) return;
      chrome.devtools.inspectedWindow.eval('location.origin', (originResult, isException) => {
        if (isException || typeof originResult !== 'string') return;
        const match = store.profiles.find(p => p.appOrigin === originResult);
        if (match && store.activeProfileId !== match.id) {
          persist({ ...store, activeProfileId: match.id });
          setStatus(`Auto-activated "${match.name}" for ${originResult}`);
        }
      });
    };
    chrome.devtools.network.onNavigated.addListener(onNavigated);
    onNavigated();
    return () => chrome.devtools.network.onNavigated.removeListener(onNavigated);
  }, [loaded, store, persist]);

  const activeProfile = store.profiles.find(p => p.id === store.activeProfileId) || null;

  const handleSelectProfile = (id: string | null) => {
    userOverrideRef.current = true;
    persist({ ...store, activeProfileId: id });
  };

  const handleNewProfile = () => {
    const profile: Profile = {
      id: newProfileId(),
      name: `Profile ${store.profiles.length + 1}`,
      rules: [],
    };
    persist({ ...store, profiles: [...store.profiles, profile], activeProfileId: profile.id });
    userOverrideRef.current = true;
  };

  const handleDeleteProfile = () => {
    if (!activeProfile) return;
    const remaining = store.profiles.filter(p => p.id !== activeProfile.id);
    persist({ ...store, profiles: remaining, activeProfileId: null });
  };

  const handleRenameProfile = (name: string) => {
    if (!activeProfile) return;
    persist({
      ...store,
      profiles: store.profiles.map(p => p.id === activeProfile.id ? { ...p, name } : p),
    });
  };

  const handleSetAppOrigin = (origin: string) => {
    if (!activeProfile) return;
    const trimmed = origin.trim();
    persist({
      ...store,
      profiles: store.profiles.map(p =>
        p.id === activeProfile.id ? { ...p, appOrigin: trimmed || undefined } : p
      ),
    });
  };

  const handleAddRule = () => {
    if (!activeProfile) return;
    const rule: Rule = {
      id: store.nextRuleId,
      source: '',
      target: defaultTarget,
      enabled: true,
    };
    persist({
      ...store,
      nextRuleId: store.nextRuleId + 1,
      profiles: store.profiles.map(p =>
        p.id === activeProfile.id ? { ...p, rules: [...p.rules, rule] } : p
      ),
    });
  };

  const handleUpdateRule = (ruleId: number, patch: Partial<Rule>) => {
    if (!activeProfile) return;
    persist({
      ...store,
      profiles: store.profiles.map(p =>
        p.id === activeProfile.id
          ? { ...p, rules: p.rules.map(r => r.id === ruleId ? { ...r, ...patch } : r) }
          : p
      ),
    });
  };

  const handleDeleteRule = (ruleId: number) => {
    if (!activeProfile) return;
    persist({
      ...store,
      profiles: store.profiles.map(p =>
        p.id === activeProfile.id
          ? { ...p, rules: p.rules.filter(r => r.id !== ruleId) }
          : p
      ),
    });
  };

  const handleDisableAll = () => {
    userOverrideRef.current = true;
    persist({ ...store, activeProfileId: null });
  };

  if (!loaded) return <div className="p-3 text-xs text-gray-400">Loading…</div>;

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-auto">
      {/* Profile selector strip */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-200 bg-gray-50 flex-wrap">
        <span className="text-xs text-gray-500">Active:</span>
        <select
          value={store.activeProfileId ?? ''}
          onChange={e => handleSelectProfile(e.target.value || null)}
          className="text-xs px-2 py-1 border border-gray-300 rounded"
        >
          <option value="">None</option>
          {store.profiles.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}{p.appOrigin ? ` (auto on ${p.appOrigin})` : ''}
            </option>
          ))}
        </select>
        <button
          onClick={handleNewProfile}
          className="px-2.5 py-1 text-xs rounded bg-purple-600 text-white hover:bg-purple-700"
        >
          + New profile
        </button>
        {activeProfile && (
          <>
            <button
              onClick={() => setEditingProfileName(v => !v)}
              className="px-2 py-1 text-xs rounded border border-gray-300 text-gray-600 hover:bg-gray-100"
            >
              Rename
            </button>
            <button
              onClick={() => setEditingAppOrigin(v => !v)}
              className="px-2 py-1 text-xs rounded border border-gray-300 text-gray-600 hover:bg-gray-100"
              title="Auto-activate this profile when inspected page origin matches"
            >
              {activeProfile.appOrigin ? `Auto: ${activeProfile.appOrigin}` : 'Set auto-origin'}
            </button>
            <button
              onClick={handleDeleteProfile}
              className="px-2 py-1 text-xs rounded border border-red-400 text-red-500 hover:bg-red-500 hover:text-white"
            >
              Delete profile
            </button>
          </>
        )}
        {store.activeProfileId && (
          <button
            onClick={handleDisableAll}
            className="ml-auto px-2 py-1 text-xs rounded border border-gray-300 text-gray-500 hover:bg-gray-100"
            title="Clear all redirect rules immediately"
          >
            Disable all
          </button>
        )}
        {status && <span className="text-[10px] text-gray-500 ml-2 truncate max-w-xs">{status}</span>}
      </div>

      {editingProfileName && activeProfile && (
        <div className="flex items-center gap-2 px-3 py-2 bg-purple-50 border-b border-purple-200">
          <span className="text-xs text-purple-700">Profile name:</span>
          <input
            autoFocus
            type="text"
            value={activeProfile.name}
            onChange={e => handleRenameProfile(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setEditingProfileName(false); }}
            className="text-xs px-2 py-1 border border-purple-300 rounded flex-1"
          />
          <button
            onClick={() => setEditingProfileName(false)}
            className="px-2 py-1 text-xs rounded bg-purple-600 text-white hover:bg-purple-700"
          >
            Done
          </button>
        </div>
      )}

      {editingAppOrigin && activeProfile && (
        <div className="flex items-center gap-2 px-3 py-2 bg-purple-50 border-b border-purple-200">
          <span className="text-xs text-purple-700">Auto-activate when inspected origin =</span>
          <input
            autoFocus
            type="text"
            value={activeProfile.appOrigin ?? ''}
            onChange={e => handleSetAppOrigin(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setEditingAppOrigin(false); }}
            placeholder="e.g. http://localhost:5173"
            className="text-xs px-2 py-1 border border-purple-300 rounded flex-1"
          />
          <button
            onClick={() => setEditingAppOrigin(false)}
            className="px-2 py-1 text-xs rounded bg-purple-600 text-white hover:bg-purple-700"
          >
            Done
          </button>
        </div>
      )}

      {/* Rules */}
      {!activeProfile ? (
        <div className="px-3 py-8 text-center text-xs text-gray-400">
          {store.profiles.length === 0
            ? 'Redirect API requests from any page to your mockr server. Create a profile per app.'
            : 'No active profile. Pick one from the dropdown above.'}
        </div>
      ) : activeProfile.rules.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-gray-400">
          <p className="mb-2">No rules in "{activeProfile.name}" yet.</p>
          <button
            onClick={handleAddRule}
            className="px-2.5 py-1 text-xs rounded bg-purple-600 text-white hover:bg-purple-700"
          >
            + Add redirect
          </button>
        </div>
      ) : (
        <>
          <table className="w-full border-collapse text-[11px]">
            <thead className="sticky top-0 bg-gray-50">
              <tr>
                <th className="w-8 px-2 py-1.5"></th>
                <th className="px-3 py-1.5 text-left font-semibold text-gray-500 text-[10px]">From</th>
                <th className="px-3 py-1.5 text-left font-semibold text-gray-500 text-[10px]">To</th>
                <th className="w-16 px-2 py-1.5"></th>
              </tr>
            </thead>
            <tbody>
              {activeProfile.rules.map(rule => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  onUpdate={patch => handleUpdateRule(rule.id, patch)}
                  onDelete={() => handleDeleteRule(rule.id)}
                />
              ))}
            </tbody>
          </table>
          <div className="px-3 py-2 border-t border-gray-100">
            <button
              onClick={handleAddRule}
              className="px-2.5 py-1 text-xs rounded border border-purple-600 text-purple-600 hover:bg-purple-600 hover:text-white"
            >
              + Add redirect
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function RuleRow({ rule, onUpdate, onDelete }: {
  rule: Rule;
  onUpdate: (patch: Partial<Rule>) => void;
  onDelete: () => void;
}) {
  const [source, setSource] = useState(rule.source);
  const [target, setTarget] = useState(rule.target);
  const dirty = source !== rule.source || target !== rule.target;
  const sourceValid = !source || isValidUrl(source);
  const targetValid = !target || isValidUrl(target);

  const save = () => {
    if (!dirty) return;
    if (!sourceValid || !targetValid) return;
    onUpdate({ source: source.trim(), target: target.trim() });
  };

  return (
    <tr className="border-b border-gray-50 hover:bg-gray-50">
      <td className="px-2 py-1 text-center">
        <input
          type="checkbox"
          checked={rule.enabled}
          onChange={e => onUpdate({ enabled: e.target.checked })}
          className="cursor-pointer"
        />
      </td>
      <td className="px-3 py-1">
        <input
          type="text"
          value={source}
          onChange={e => setSource(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && save()}
          onBlur={save}
          placeholder="https://api.real.com"
          className={`w-full text-[11px] font-mono px-1 py-0.5 border rounded bg-transparent focus:outline-none ${
            sourceValid ? 'border-transparent hover:border-gray-200 focus:border-purple-600' : 'border-red-400'
          }`}
        />
      </td>
      <td className="px-3 py-1">
        <input
          type="text"
          value={target}
          onChange={e => setTarget(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && save()}
          onBlur={save}
          placeholder="http://localhost:4000"
          className={`w-full text-[11px] font-mono px-1 py-0.5 border rounded bg-transparent focus:outline-none ${
            targetValid ? 'border-transparent hover:border-gray-200 focus:border-purple-600' : 'border-red-400'
          }`}
        />
      </td>
      <td className="px-2 py-1 text-center">
        <button
          onClick={onDelete}
          className="px-1.5 py-0.5 text-[10px] rounded border border-red-400 text-red-500 hover:bg-red-500 hover:text-white"
        >
          ×
        </button>
      </td>
    </tr>
  );
}
