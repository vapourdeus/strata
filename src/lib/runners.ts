import type { AgentModelId, AgentRunner } from '../types/strata';

/** The models Strata can run. */
export const RUNNERS: Record<AgentModelId, AgentRunner> = {
  'claude-opus': { id: 'claude-opus', name: 'Claude Opus 5.5', provider: 'Anthropic', quotaRemaining: 4 },
  codex: { id: 'codex', name: 'GPT-6.2 Sol', provider: 'OpenAI', quotaRemaining: 86 },
  gemini: { id: 'gemini', name: 'Gemini 3.1 Pro', provider: 'Google', quotaRemaining: 92 },
  fable: { id: 'fable', name: 'Claude Fable 5.2', provider: 'Anthropic', quotaRemaining: 74 },
};
