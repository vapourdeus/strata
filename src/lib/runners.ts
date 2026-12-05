import type { AgentModelId, AgentRunner, AgentRunnerStatus } from '../types/strata';

/** The models Strata can run. Which account runs them is decided on the server. */
export const RUNNERS: Record<AgentModelId, AgentRunner> = {
  'claude-opus': { id: 'claude-opus', name: 'Claude Opus 5.5', provider: 'Anthropic' },
  codex: { id: 'codex', name: 'GPT-6.2 Sol', provider: 'OpenAI' },
  gemini: { id: 'gemini', name: 'Gemini 3.1 Pro', provider: 'Google' },
  fable: { id: 'fable', name: 'Claude Fable 5.2', provider: 'Anthropic' },
};

/** What the model pickers show instead of a quota figure: no CLI reports remaining usage. */
export function runnerState(r: AgentRunner & Partial<AgentRunnerStatus>): string {
  if (r.limited) return 'At its limit';
  if (r.available === false) return 'Not connected';
  if (r.backend === 'local') return 'Local';
  return (r.accounts ?? 0) > 1 ? `${r.accounts} accounts` : 'Ready';
}
