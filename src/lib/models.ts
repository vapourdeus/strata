import type { AgentModelId, ReasoningEffort } from '../types/strata';

export interface ReasoningOption {
  id: ReasoningEffort;
  label: string;
  hint: string;
}

export const REASONING_LEVELS: ReasoningOption[] = [
  { id: 'low', label: 'Low', hint: 'Fastest, minimal reasoning' },
  { id: 'medium', label: 'Medium', hint: 'Balanced speed and depth' },
  { id: 'high', label: 'High', hint: 'Deep reasoning for hard tasks' },
  { id: 'max', label: 'Max', hint: 'Maximum thinking budget' },
];

export const reasoningLabel = (level?: ReasoningEffort): string =>
  REASONING_LEVELS.find((r) => r.id === level)?.label ?? 'Medium';

export interface ModelOption {
  id: string;
  label: string;
  note?: string;
}

export interface ProviderCatalog {
  /** The runner that talks to this provider. */
  runnerId: AgentModelId;
  provider: string;
  models: ModelOption[];
  defaultModel: string;
}

/**
 * Curated starting list per provider. When a key or CLI session exists, the server also asks the
 * provider for its live model list, and any model id can be typed in by hand.
 */
export const MODEL_CATALOG: ProviderCatalog[] = [
  {
    runnerId: 'claude-opus',
    provider: 'Anthropic',
    defaultModel: 'claude-opus-5-5',
    models: [
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'Most capable' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Deep work and long tasks' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Fast and capable' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Quickest, lowest cost' },
    ],
  },
  {
    runnerId: 'codex',
    provider: 'OpenAI',
    defaultModel: 'gpt-6.2-sol',
    models: [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', note: 'Most capable' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'Balanced' },
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', note: 'Previous generation' },
    ],
  },
  {
    runnerId: 'gemini',
    provider: 'Google',
    defaultModel: 'gemini-3.1-pro-preview',
    models: [
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', note: 'Most capable' },
      { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', note: 'Fast' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Lowest cost' },
      { id: 'gemini-flash-latest', label: 'Gemini Flash (latest)', note: 'Always the newest Flash' },
    ],
  },
];

/** Older workspaces stored Fable as its own runner. It is an Anthropic model. */
export const providerRunner = (id: AgentModelId): AgentModelId => (id === 'fable' ? 'claude-opus' : id);

export const catalogFor = (id: AgentModelId) => MODEL_CATALOG.find((p) => p.runnerId === providerRunner(id))!;

/** A readable name for any model id, including ones typed in by hand. */
export function modelLabel(id: string): string {
  for (const p of MODEL_CATALOG) {
    const m = p.models.find((x) => x.id === id);
    if (m) return m.label;
  }
  return id
    .replace(/^models\//, '')
    .split('-')
    .map((w, i) => (i === 0 && /^gpt$/i.test(w) ? 'GPT' : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

type RunnerHealth = { available?: boolean; limitedUntil?: string; signInExpired?: boolean };

/**
 * Where a thread goes when its provider hits a usage limit: the first other provider that can run
 * right now, so a Codex thread can hand back to Claude as well as the other way round.
 */
export function handoffTarget(
  from: AgentModelId | undefined,
  runners: Partial<Record<string, RunnerHealth>>,
  now = Date.now()
): AgentModelId | undefined {
  const fromProvider = from ? providerRunner(from) : undefined;
  return MODEL_CATALOG.map((p) => p.runnerId).find((id) => {
    const r = runners[id];
    if (id === fromProvider || !r || r.available === false || r.signInExpired) return false;
    return !(r.limitedUntil && new Date(r.limitedUntil).getTime() > now);
  });
}

/** What pickers show instead of a usage figure: no CLI or API reports how much is left. */
export function runnerState(r?: { available?: boolean; backend?: string; limitedUntil?: string; accounts?: number; signInExpired?: boolean }): string {
  if (!r) return 'Not connected';
  if (r.limitedUntil && new Date(r.limitedUntil).getTime() > Date.now()) {
    return `At its limit until ${new Date(r.limitedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  }
  if (r.backend === 'local' || r.available === false) return 'Not connected';
  if (r.signInExpired) return 'Sign-in expired';
  return (r.accounts ?? 1) > 1 ? `Ready, ${r.accounts} accounts` : 'Ready';
}
