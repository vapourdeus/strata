import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { AgentModelId, AgentRunner, AgentRunnerStatus } from '../types/strata';
import { api } from '../lib/api';
import { runnerState } from '../lib/runners';
import { MODEL_CATALOG, catalogFor, modelLabel, providerRunner, type ModelOption, type ProviderCatalog } from '../lib/models';

type Provider = ProviderCatalog & { live?: boolean; selected: string };
type Runners = Record<string, AgentRunner & Partial<AgentRunnerStatus>>;

let cached: Provider[] | null = null;

/** Picked models live on the server; tell every open picker and the workspace when one changes. */
export const RUNNERS_EVENT = 'strata:runners';

async function loadProviders(): Promise<Provider[]> {
  try {
    cached = (await api<{ providers: Provider[] }>('/api/models')).providers;
  } catch {
    cached ??= MODEL_CATALOG.map((p) => ({ ...p, selected: p.defaultModel }));
  }
  return cached;
}

/**
 * Pick a provider, then one of its models. The model is remembered per provider for the whole
 * workspace, and the runner id passed to `onChange` is the provider's.
 */
export function ModelMenu({
  value,
  onChange,
  runners,
  placement = 'up',
  align = 'right',
  disabled,
  showQuota,
  dataGuide,
}: {
  value: AgentModelId;
  onChange: (runnerId: AgentModelId) => void;
  runners: Runners;
  placement?: 'up' | 'down';
  align?: 'left' | 'right';
  disabled?: boolean;
  showQuota?: boolean;
  dataGuide?: string;
}) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<Provider[]>(cached ?? MODEL_CATALOG.map((p) => ({ ...p, selected: p.defaultModel })));
  const [focus, setFocus] = useState<AgentModelId>(providerRunner(value));
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setFocus(providerRunner(value));
    setError(null);
    void loadProviders().then(setProviders);
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open, value]);

  const runner = runners[value] ?? runners[providerRunner(value)];
  const provider = providers.find((p) => p.runnerId === focus) ?? providers[0];

  const pick = async (runnerId: AgentModelId, model: string) => {
    setError(null);
    const current = providers.find((p) => p.runnerId === runnerId);
    if (current && current.selected !== model) {
      try {
        const res = await fetch('/api/models', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runnerId, model }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not save the model');
        const { runners: list } = (await res.json()) as { runners: AgentRunnerStatus[] };
        window.dispatchEvent(new CustomEvent(RUNNERS_EVENT, { detail: list }));
      } catch (e) {
        // Offline preview: keep the choice for this session only.
        if (!(e instanceof TypeError)) {
          setError((e as Error).message);
          return;
        }
      }
      cached = providers.map((p) => (p.runnerId === runnerId ? { ...p, selected: model } : p));
      setProviders(cached);
    }
    onChange(runnerId);
    setOpen(false);
    setCustom('');
  };

  const label = runner?.name ?? modelLabel(catalogFor(value).defaultModel);

  return (
    <div ref={ref} className="relative" data-guide={dataGuide}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2.5 rounded-[6px] bg-subtle hover-surface border border-hairline flex items-center gap-1.5 text-[12px] text-primary cursor-pointer disabled:opacity-50"
      >
        <span className="text-muted">{catalogFor(value).provider}</span>
        <span>{label}</span>
        {showQuota && runner && <span className="text-muted">{runnerState(runner)}</span>}
        <ChevronDown className="w-3.5 h-3.5 text-muted" strokeWidth={1.5} />
      </button>

      {open && (
        <div
          data-guide="model-open"
          className={`absolute z-40 ${placement === 'up' ? 'bottom-9' : 'top-9'} ${align === 'right' ? 'right-0' : 'left-0'} w-[440px] rounded-[10px] bg-elevated border border-strong overflow-hidden`}
        >
          <div className="flex">
            <div className="w-[148px] border-r border-hairline p-1 space-y-0.5">
              <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-muted">Provider</div>
              {providers.map((p) => {
                const status = runners[p.runnerId];
                return (
                  <button
                    key={p.runnerId}
                    type="button"
                    onMouseEnter={() => setFocus(p.runnerId)}
                    onClick={() => setFocus(p.runnerId)}
                    className={`w-full h-10 px-2.5 rounded-[6px] flex items-center justify-between text-left cursor-pointer ${focus === p.runnerId ? 'bg-subtle' : 'hover-surface'}`}
                  >
                    <span className="min-w-0">
                      <span className="block text-[12.5px] text-primary">{p.provider}</span>
                      <span className="block text-[11px] text-muted truncate">{status?.available ? 'Connected' : 'Offline answers'}</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
                  </button>
                );
              })}
            </div>

            <div className="flex-1 min-w-0 p-1">
              <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-muted flex items-center justify-between">
                <span>{provider.provider} models</span>
                {provider.live && <span>From your account</span>}
              </div>
              <div className="max-h-[240px] overflow-y-auto space-y-0.5">
                {provider.models.map((m: ModelOption) => {
                  const active = providerRunner(value) === provider.runnerId && provider.selected === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void pick(provider.runnerId, m.id)}
                      className="w-full min-h-9 px-2.5 py-1.5 rounded-[6px] hover-surface flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <span className="min-w-0">
                        <span className="block text-[12.5px] text-primary truncate">{m.label}</span>
                        {m.note && <span className="block text-[11px] text-muted">{m.note}</span>}
                      </span>
                      {active && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />}
                      {!active && provider.selected === m.id && <Check className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />}
                    </button>
                  );
                })}
              </div>
              <form
                className="mt-1 p-1.5 border-t border-hairline flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (custom.trim()) void pick(provider.runnerId, custom.trim());
                }}
              >
                <input
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                  placeholder={`Another ${provider.provider} model id`}
                  className="flex-1 min-w-0 h-7 px-2 rounded-[6px] bg-surface border border-hairline text-[12px] text-primary placeholder:text-muted outline-none font-mono"
                />
                <button type="submit" disabled={!custom.trim()} className="h-7 px-2.5 rounded-[6px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
                  Use
                </button>
              </form>
              {error && <p className="px-2.5 pb-1.5 text-[11.5px] text-secondary">{error}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
