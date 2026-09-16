import { useCallback, useEffect, useState } from 'react';
import { api, formatDelay, pretty, type DelayState, type FaultState, type TargetState } from '../api.js';
import { Page } from '../components/Page.js';
import { useToast } from '../components/toast.js';
import { AutoTextarea, Button, Field, LinkButton, Panel, SectionTitle, Segmented, TextInput } from '../components/ui.js';

/**
 * Settings — the server-wide switches: global delay, global fault injection,
 * proxy target, reset. Every control maps one-to-one onto a runtime control
 * route, so anything done here can be scripted from a test.
 */

type DelayMode = 'off' | 'fixed' | 'jitter';

const PRESETS: Array<{ label: string; value: number | { min: number; max: number } | null }> = [
  { label: 'none', value: null },
  { label: 'fast 3G 150ms', value: 150 },
  { label: 'slow 600ms', value: 600 },
  { label: 'flaky 100–1200ms', value: { min: 100, max: 1200 } },
];

export function SettingsPage() {
  const toast = useToast();
  const [delay, setDelay] = useState<DelayState | null>(null);
  const [fault, setFault] = useState<FaultState | null>(null);
  const [target, setTarget] = useState<TargetState | null>(null);

  const [mode, setMode] = useState<DelayMode>('off');
  const [fixed, setFixed] = useState('300');
  const [min, setMin] = useState('100');
  const [max, setMax] = useState('600');

  const [rate, setRate] = useState('0.25');
  const [status, setStatus] = useState('500');
  const [faultBody, setFaultBody] = useState('');

  const [targetInput, setTargetInput] = useState('');

  const load = useCallback(async () => {
    try {
      const [delayState, faultState, targetState] = await Promise.all([api.delay(), api.fault(), api.target()]);
      setDelay(delayState);
      setFault(faultState);
      setTarget(targetState);

      if (delayState.global === null) setMode('off');
      else if (typeof delayState.global === 'number') {
        setMode('fixed');
        setFixed(String(delayState.global));
      } else {
        setMode('jitter');
        setMin(String(delayState.global.min));
        setMax(String(delayState.global.max));
      }

      if (faultState.global) {
        setRate(String(faultState.global.rate));
        setStatus(String(faultState.global.status ?? 500));
        if (faultState.global.body !== undefined) setFaultBody(pretty(faultState.global.body));
      }
      if (targetState.target) setTargetInput(targetState.target);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyDelay = async (value: number | { min: number; max: number } | null) => {
    if (await toast.run(() => api.setGlobalDelay(value), `Global delay ${value === null ? 'cleared' : 'set'}`)) {
      await load();
    }
  };

  const routeDelays = delay?.endpoints.filter((entry) => entry.delay !== null) ?? [];
  const routeFaults = fault?.endpoints.filter((entry) => entry.fault !== null) ?? [];
  const namedTargets = Object.entries(target?.targets ?? {});

  return (
    <Page
      href="/__mockr/ui/settings"
      title="Settings"
      subtitle="Server-wide switches — latency, faults, proxy target and reset."
    >
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Panel>
          <SectionTitle>Global delay</SectionTitle>
          <p className="text-muted">
            Applies to every request that has no per-route delay — proxied and unmatched ones too. A route-level delay
            always wins.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              mono={false}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'off', label: 'off' },
                { value: 'fixed', label: 'fixed' },
                { value: 'jitter', label: 'jitter' },
              ]}
            />
            {mode === 'fixed' ? (
              <label className="flex items-center gap-1.5">
                <span className="text-muted">ms</span>
                <span className="w-24">
                  <TextInput type="number" value={fixed} onChange={setFixed} />
                </span>
              </label>
            ) : null}
            {mode === 'jitter' ? (
              <>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted">min</span>
                  <span className="w-20">
                    <TextInput type="number" value={min} onChange={setMin} />
                  </span>
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted">max</span>
                  <span className="w-20">
                    <TextInput type="number" value={max} onChange={setMax} />
                  </span>
                </label>
              </>
            ) : null}
            <Button
              variant="primary"
              title="Apply global delay"
              onClick={() =>
                void applyDelay(
                  mode === 'off' ? null : mode === 'fixed' ? Number(fixed) : { min: Number(min), max: Number(max) },
                )
              }
            >
              Apply
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-muted">Presets:</span>
            {PRESETS.map((preset) => (
              <Button key={preset.label} onClick={() => void applyDelay(preset.value)}>
                {preset.label}
              </Button>
            ))}
          </div>
          <p className="mt-2 font-mono text-xs text-muted">
            global: {formatDelay(delay?.global ?? null)}
            {routeDelays.length > 0
              ? ` · per-route: ${routeDelays.map((entry) => `${entry.url} ${formatDelay(entry.delay)}`).join(', ')}`
              : ''}
          </p>
        </Panel>

        <Panel>
          <SectionTitle>Global fault injection</SectionTitle>
          <p className="text-muted">
            Fails a share of requests with a canned response before any handler runs. A per-endpoint fault wins over
            this.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span className="text-muted">rate</span>
              <span className="w-20">
                <TextInput type="number" value={rate} onChange={setRate} />
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-muted">status</span>
              <span className="w-20">
                <TextInput type="number" value={status} onChange={setStatus} />
              </span>
            </label>
            <Button
              variant="primary"
              title="Apply global fault"
              onClick={async () => {
                const payload: { rate: number; status: number; body?: unknown } = {
                  rate: Number(rate),
                  status: Number(status),
                };
                if (faultBody.trim() !== '') {
                  try {
                    payload.body = JSON.parse(faultBody);
                  } catch {
                    toast.push('Fault body is not valid JSON', 'error');
                    return;
                  }
                }
                if (await toast.run(() => api.setGlobalFault(payload), 'Global fault set')) await load();
              }}
            >
              Apply
            </Button>
            <Button
              onClick={async () => {
                if (await toast.run(() => api.setGlobalFault(null), 'Global fault cleared')) await load();
              }}
            >
              Clear
            </Button>
          </div>
          <div className="mt-2">
            <Field label="Fault body (JSON, optional)">
              <AutoTextarea value={faultBody} onChange={setFaultBody} minRows={2} />
            </Field>
          </div>
          <p className="font-mono text-xs text-muted">
            global:{' '}
            {fault?.global ? `${Math.round(fault.global.rate * 100)}% → ${fault.global.status ?? 500}` : 'off'}
            {routeFaults.length > 0
              ? ` · per-route: ${routeFaults
                  .map((entry) => `${entry.url} ${Math.round((entry.fault?.rate ?? 0) * 100)}%`)
                  .join(', ')}`
              : ''}
          </p>
        </Panel>

        <Panel>
          <SectionTitle>Proxy target</SectionTitle>
          <p className="text-muted">
            Where unmocked requests go. A name from <code className="font-mono">proxy.targets</code> works too.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-[14rem] grow">
              <TextInput value={targetInput} onChange={setTargetInput} mono placeholder="http://localhost:8080" />
            </span>
            <Button
              variant="primary"
              onClick={async () => {
                if (await toast.run(() => api.setTarget(targetInput.trim()), 'Target switched')) await load();
              }}
            >
              Switch
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (await toast.run(() => api.setTarget(null), 'Proxy disabled')) await load();
              }}
            >
              Disable proxy
            </Button>
          </div>
          {namedTargets.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-muted">Named:</span>
              {namedTargets.map(([name, url]) => (
                <Button
                  key={name}
                  title={url}
                  onClick={async () => {
                    if (await toast.run(() => api.setTarget(name), `Target switched to ${name}`)) await load();
                  }}
                >
                  {name}
                </Button>
              ))}
            </div>
          ) : null}
          <p className="mt-2 font-mono text-xs text-muted">
            target: {target?.target ?? 'none'} · proxy {target?.enabled ? 'on' : 'off'}
          </p>
        </Panel>

        <Panel>
          <SectionTitle>Server</SectionTitle>
          <p className="text-muted">
            Reset restores every store, handler, delay, fault and scenario pin — the same thing{' '}
            <code className="font-mono">server.reset()</code> does.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              onClick={async () => {
                if (await toast.run(() => api.reset(), 'Server reset')) await load();
              }}
            >
              Reset server
            </Button>
            <Button onClick={() => void toast.run(() => api.clearRequests(), 'Request log cleared')}>
              Clear request log
            </Button>
            <LinkButton href="/__mockr/openapi.json">OpenAPI JSON</LinkButton>
            <LinkButton href="/__mockr/swagger">Swagger UI</LinkButton>
          </div>
          <p className="mt-2 mb-0 text-muted">
            Control routes used here: <code className="font-mono">/__mockr/delay</code>,{' '}
            <code className="font-mono">/__mockr/fault</code>, <code className="font-mono">/__mockr/target</code>,{' '}
            <code className="font-mono">/__mockr/reset</code>, <code className="font-mono">/__mockr/requests</code>.
          </p>
        </Panel>
      </div>
    </Page>
  );
}
