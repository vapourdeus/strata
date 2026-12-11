import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { AgentModelId, AgentRunner, AgentRunnerStatus, ReasoningEffort } from '../types/strata';
import { api } from '../lib/api';
import { MODEL_CATALOG, REASONING_LEVELS, catalogFor, modelLabel, providerRunner, reasoningLabel, runnerState, type ModelOption, type ProviderCatalog } from '../lib/models';

type Provider = ProviderCatalog & { live?: boolean; selected: string; reasoning?: ReasoningEffort };
type Runners = Record<string, AgentRunner & Partial<AgentRunnerStatus>>;

export interface AiAccountSummary {
  id: string;
  provider: 'claude' | 'codex' | 'gemini';
  label: string;
  memberId?: string;
  limitedUntil?: number;
  ready: boolean;
}

let cached: Provider[] | null = null;
let cachedAccounts: AiAccountSummary[] | null = null;
let cachedMe = '';

/** Picked models live on the server; tell every open picker and the workspace when one changes. */
export const RUNNERS_EVENT = 'strata:runners';
/** Dispatched when AI accounts are added, removed, or signed in so ModelMenu refreshes. */
export const ACCOUNTS_EVENT = 'strata:accounts';

const providerKeyOf = (runnerId: AgentModelId): 'claude' | 'codex' | 'gemini' =>
  runnerId === 'codex' ? 'codex' : runnerId === 'gemini' ? 'gemini' : 'claude';

/** Read the user's selected named AI login (if any) for a runner from localStorage. */
export function selectedAccountFor(runnerId: AgentModelId): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const v = localStorage.getItem(`strata.aiAccount.${providerKeyOf(runnerId)}`);
  return v || undefined;
}

export function setSelectedAccountFor(runnerId: AgentModelId, accountId: string | undefined) {
  if (typeof window === 'undefined') return;
  const key = `strata.aiAccount.${providerKeyOf(runnerId)}`;
  if (accountId) localStorage.setItem(key, accountId);
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(ACCOUNTS_EVENT));
}

/** Read this user's own picked model ID for a provider (prevents teammates' picks from clobbering yours). */
export function selectedModelFor(runnerId: AgentModelId): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const v = localStorage.getItem(`strata.aiModel.${providerKeyOf(runnerId)}`);
  return v || undefined;
}

export function setSelectedModelFor(runnerId: AgentModelId, model: string | undefined) {
  if (typeof window === 'undefined') return;
  const key = `strata.aiModel.${providerKeyOf(runnerId)}`;
  if (model) localStorage.setItem(key, model);
  else localStorage.removeItem(key);
}

async function loadAccounts(): Promise<{ accounts: AiAccountSummary[]; me: string }> {
  try {
    const res = await api<{ accounts: AiAccountSummary[]; me: string }>('/api/ai-accounts');
    cachedAccounts = res.accounts ?? [];
    cachedMe = res.me ?? '';
  } catch {
    cachedAccounts ??= [];
  }
  return { accounts: cachedAccounts, me: cachedMe };
}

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
  showStatus,
  dataGuide,
}: {
  value: AgentModelId;
  onChange: (runnerId: AgentModelId) => void;
  runners: Runners;
  placement?: 'up' | 'down';
  align?: 'left' | 'right';
  disabled?: boolean;
  showStatus?: boolean;
  dataGuide?: string;
}) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<Provider[]>(cached ?? MODEL_CATALOG.map((p) => ({ ...p, selected: p.defaultModel })));
  const [accounts, setAccounts] = useState<AiAccountSummary[]>(cachedAccounts ?? []);
  const [me, setMe] = useState(cachedMe);
  const [pickedAccounts, setPickedAccounts] = useState<Record<string, string | undefined>>(() => ({
    claude: selectedAccountFor('claude-opus'),
    codex: selectedAccountFor('codex'),
    gemini: selectedAccountFor('gemini'),
  }));
  const [pickedModels, setPickedModels] = useState<Record<string, string | undefined>>(() => ({
    claude: selectedModelFor('claude-opus'),
    codex: selectedModelFor('codex'),
    gemini: selectedModelFor('gemini'),
  }));
  const [focus, setFocus] = useState<AgentModelId>(providerRunner(value));
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    void loadAccounts().then((r) => {
      setAccounts(r.accounts);
      setMe(r.me);
    });
    const syncAccounts = () => {
      setPickedAccounts({
        claude: selectedAccountFor('claude-opus'),
        codex: selectedAccountFor('codex'),
        gemini: selectedAccountFor('gemini'),
      });
      setPickedModels({
        claude: selectedModelFor('claude-opus'),
        codex: selectedModelFor('codex'),
        gemini: selectedModelFor('gemini'),
      });
      void loadAccounts().then((r) => {
        setAccounts(r.accounts);
        setMe(r.me);
      });
    };
    window.addEventListener(ACCOUNTS_EVENT, syncAccounts);
    return () => window.removeEventListener(ACCOUNTS_EVENT, syncAccounts);
  }, []);

  useEffect(() => {
    if (!open) return;
    setFocus(providerRunner(value));
    setError(null);
    void loadProviders().then(setProviders);
    void loadAccounts().then((r) => {
      setAccounts(r.accounts);
      setMe(r.me);
    });
    // Limits and expired sign-ins change as runs happen, so read them fresh whenever the picker opens.
    void api<AgentRunnerStatus[]>('/api/runners')
      .then((list) => window.dispatchEvent(new CustomEvent(RUNNERS_EVENT, { detail: list })))
      .catch(() => undefined);
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const reflow = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', reflow);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', reflow);
    };
  }, [open, value]);

  // The menu floats above everything (modals crop their children), placed beside the button and kept on screen.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const b = ref.current?.getBoundingClientRect();
      const p = pop.current;
      if (!b || !p) return;
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      const m = 8;
      let left = align === 'right' ? b.right - w : b.left;
      left = Math.max(m, Math.min(left, window.innerWidth - w - m));
      const above = b.top - h - 6;
      const below = b.bottom + 6;
      const preferUp = placement === 'up';
      let top = preferUp ? (above >= m ? above : below) : below + h <= window.innerHeight - m ? below : above;
      top = Math.max(m, Math.min(top, window.innerHeight - h - m));
      setPos({ left, top });
    };
    place();
    const onScroll = (e: Event) => {
      if (pop.current?.contains(e.target as Node)) return;
      place();
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open, align, placement, providers, focus]);

  const runner = runners[value] ?? runners[providerRunner(value)];
  const provider = providers.find((p) => p.runnerId === focus) ?? providers[0];

  const pick = async (runnerId: AgentModelId, model: string) => {
    setError(null);
    setSelectedModelFor(runnerId, model);
    setPickedModels((prev) => ({ ...prev, [providerKeyOf(runnerId)]: model }));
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
    onChange(runnerId);
    setOpen(false);
    setCustom('');
  };

  const pickReasoning = async (runnerId: AgentModelId, reasoning: ReasoningEffort) => {
    setError(null);
    try {
      const res = await fetch('/api/models', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runnerId, reasoning }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not save reasoning level');
      const { runners: list } = (await res.json()) as { runners: AgentRunnerStatus[] };
      window.dispatchEvent(new CustomEvent(RUNNERS_EVENT, { detail: list }));
    } catch (e) {
      if (!(e instanceof TypeError)) {
        setError((e as Error).message);
        return;
      }
    }
    cached = providers.map((p) => (p.runnerId === runnerId ? { ...p, reasoning } : p));
    setProviders(cached);
  };

  const activeProvKey = providerKeyOf(value);
  const pickedModelId = pickedModels[activeProvKey];
  const label = pickedModelId ? modelLabel(pickedModelId) : (runner?.name ?? modelLabel(catalogFor(value).defaultModel));
  const currentReasoning = runner?.reasoning ?? providers.find((p) => p.runnerId === providerRunner(value))?.reasoning ?? 'medium';
  const activeAccountId = pickedAccounts[activeProvKey];
  const activeAccountLabel =
    activeAccountId === 'machine'
      ? 'This computer'
      : accounts.find((a) => a.id === activeAccountId && a.provider === activeProvKey)?.label;
  const focusProvKey = providerKeyOf(provider.runnerId);
  const focusAccounts = accounts.filter((a) => a.provider === focusProvKey && a.ready);
  const focusPickedAccount = pickedAccounts[focusProvKey];

  return (
    <div ref={ref} className="relative" data-guide={dataGuide}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2.5 rounded-[6px] bg-subtle hover-surface border border-hairline inline-flex items-center gap-1.5 text-[12px] text-primary whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
      >
        <span className="text-muted shrink-0">{catalogFor(value).provider}</span>
        <span className="shrink-0">{label}</span>
        <span className="text-[11px] px-1.5 py-0.5 rounded bg-canvas text-muted shrink-0">{reasoningLabel(currentReasoning)}</span>
        {activeAccountLabel && (
          <span className="text-[11px] px-1.5 py-0.5 rounded bg-canvas border border-hairline text-secondary max-w-[110px] truncate" title={`Using login: ${activeAccountLabel}`}>
            {activeAccountLabel}
          </span>
        )}
        {showStatus && runner && <span className="text-muted hidden xl:inline shrink-0">{runnerState(runner)}</span>}
        <ChevronDown className="w-3.5 h-3.5 text-muted" strokeWidth={1.5} />
      </button>

      {open &&
        createPortal(
        <div
          ref={pop}
          data-guide="model-open"
          style={{ position: 'fixed', left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
          className="z-[80] w-[440px] max-w-[calc(100vw-16px)] rounded-[10px] bg-elevated border border-strong overflow-hidden"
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
                    onClick={() => setFocus(p.runnerId)}
                    className={`w-full h-10 px-2.5 rounded-[6px] flex items-center justify-between text-left cursor-pointer ${focus === p.runnerId ? 'bg-subtle' : 'hover-surface'}`}
                  >
                    <span className="min-w-0">
                      <span className="block text-[12.5px] text-primary">{p.provider}</span>
                      <span className="block text-[11px] text-muted truncate">{runnerState(status)}</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
                  </button>
                );
              })}
            </div>

            <div className="flex-1 min-w-0 p-1">
              <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-muted flex items-center justify-between">
                <span>{provider.provider} models</span>
                {provider.live && <span>Your account</span>}
              </div>
              <div className="max-h-[240px] overflow-y-auto space-y-0.5">
                {provider.models.map((m: ModelOption) => {
                  const chosenForFocus = pickedModels[providerKeyOf(provider.runnerId)] ?? provider.selected;
                  const active = providerRunner(value) === provider.runnerId && chosenForFocus === m.id;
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
                      {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={2} />}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 pt-2 px-1.5 border-t border-hairline space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-muted px-1">
                  <span>Reasoning level</span>
                  <span className="truncate ml-2">{REASONING_LEVELS.find((r) => r.id === (provider.reasoning ?? 'medium'))?.hint}</span>
                </div>
                <div className="grid grid-cols-4 gap-1" role="group" aria-label="Reasoning level">
                  {REASONING_LEVELS.map((lvl) => {
                    const sel = (provider.reasoning ?? 'medium') === lvl.id;
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        aria-pressed={sel}
                        onClick={() => void pickReasoning(provider.runnerId, lvl.id)}
                        className={`h-7 rounded-[6px] text-[11.5px] cursor-pointer transition-colors ${
                          sel ? 'bg-selected text-primary font-medium border border-strong' : 'bg-canvas text-muted hover:text-primary border border-hairline'
                        }`}
                      >
                        {lvl.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              {focusAccounts.length > 0 && (
                <div className="mt-1 pt-2 px-1.5 border-t border-hairline space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-muted px-1">
                    <span>AI login</span>
                    <span>Toggle saved account</span>
                  </div>
                  <div className="flex flex-wrap gap-1" role="group" aria-label="AI account">
                    <button
                      type="button"
                      aria-pressed={!focusPickedAccount}
                      onClick={() => setSelectedAccountFor(provider.runnerId, undefined)}
                      className={`h-7 px-2 rounded-[6px] text-[11.5px] cursor-pointer transition-colors ${
                        !focusPickedAccount ? 'bg-selected text-primary font-medium border border-strong' : 'bg-canvas text-muted hover:text-primary border border-hairline'
                      }`}
                    >
                      Auto
                    </button>
                    {focusAccounts.map((acc) => {
                      const sel = focusPickedAccount === acc.id;
                      const ownerTag = acc.memberId ? (acc.memberId === me ? 'Yours' : 'Personal') : 'Shared';
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          aria-pressed={sel}
                          onClick={() => setSelectedAccountFor(provider.runnerId, acc.id)}
                          title={`${acc.label} (${ownerTag})`}
                          className={`h-7 px-2 rounded-[6px] text-[11.5px] cursor-pointer transition-colors max-w-[160px] truncate ${
                            sel ? 'bg-selected text-primary font-medium border border-strong' : 'bg-canvas text-muted hover:text-primary border border-hairline'
                          }`}
                        >
                          {acc.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      aria-pressed={focusPickedAccount === 'machine'}
                      onClick={() => setSelectedAccountFor(provider.runnerId, 'machine')}
                      className={`h-7 px-2 rounded-[6px] text-[11.5px] cursor-pointer transition-colors ${
                        focusPickedAccount === 'machine' ? 'bg-selected text-primary font-medium border border-strong' : 'bg-canvas text-muted hover:text-primary border border-hairline'
                      }`}
                    >
                      This PC
                    </button>
                  </div>
                </div>
              )}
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
        </div>,
        document.body
      )}
    </div>
  );
}
