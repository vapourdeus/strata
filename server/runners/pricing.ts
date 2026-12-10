/*
 * Editable per-model USD pricing estimates (per 1M tokens) and usage record persistence/aggregation.
 * All figures are estimates for workspace budgeting and do not replace provider billing statements.
 */
import type { AgentModelId, AgentRunnerStatus } from '../../src/types/strata';
import type { Store } from '../db/store';
import { uid } from '../util';

export interface ModelPrice {
  /** Estimated USD per 1,000,000 input tokens. */
  inputPer1M: number;
  /** Estimated USD per 1,000,000 output tokens. */
  outputPer1M: number;
  /** Always true: prices in this table are editable estimates. */
  estimated: true;
}

/**
 * Editable USD-per-1M-tokens price table (estimates).
 * Exact model IDs match first; prefix entries act as fallbacks for dated snapshots.
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  // Anthropic Claude
  'claude-opus-5-5': { inputPer1M: 15, outputPer1M: 75, estimated: true },
  'claude-opus-4-6': { inputPer1M: 15, outputPer1M: 75, estimated: true },
  'claude-opus-4-5': { inputPer1M: 15, outputPer1M: 75, estimated: true },
  'claude-opus': { inputPer1M: 15, outputPer1M: 75, estimated: true },
  'claude-sonnet-4-6': { inputPer1M: 3, outputPer1M: 15, estimated: true },
  'claude-sonnet-4-5': { inputPer1M: 3, outputPer1M: 15, estimated: true },
  'claude-sonnet': { inputPer1M: 3, outputPer1M: 15, estimated: true },
  'claude-haiku-4-5': { inputPer1M: 0.8, outputPer1M: 4, estimated: true },
  'claude-haiku': { inputPer1M: 0.8, outputPer1M: 4, estimated: true },
  'claude-fable-5-2': { inputPer1M: 5, outputPer1M: 25, estimated: true },
  fable: { inputPer1M: 5, outputPer1M: 25, estimated: true },

  // OpenAI / Codex
  'gpt-6.2-sol': { inputPer1M: 5, outputPer1M: 20, estimated: true },
  'gpt-5.4': { inputPer1M: 2.5, outputPer1M: 15, estimated: true },
  'gpt-5.3-codex': { inputPer1M: 2.5, outputPer1M: 15, estimated: true },
  'gpt-5': { inputPer1M: 2.5, outputPer1M: 10, estimated: true },
  'gpt-4.1-mini': { inputPer1M: 0.4, outputPer1M: 1.6, estimated: true },
  'gpt-4.1': { inputPer1M: 2, outputPer1M: 8, estimated: true },
  'o4-mini': { inputPer1M: 1.1, outputPer1M: 4.4, estimated: true },
  o3: { inputPer1M: 2, outputPer1M: 8, estimated: true },
  codex: { inputPer1M: 2.5, outputPer1M: 15, estimated: true },

  // Google Gemini
  'gemini-3.1-pro-preview': { inputPer1M: 2, outputPer1M: 12, estimated: true },
  'gemini-3.1-pro': { inputPer1M: 2, outputPer1M: 12, estimated: true },
  'gemini-2.5-pro': { inputPer1M: 1.25, outputPer1M: 10, estimated: true },
  'gemini-2.5-flash': { inputPer1M: 0.15, outputPer1M: 0.6, estimated: true },
  gemini: { inputPer1M: 1.25, outputPer1M: 10, estimated: true },
};

const DEFAULT_PRICE: ModelPrice = { inputPer1M: 3, outputPer1M: 15, estimated: true };

/** Look up estimated per-1M-token pricing for a model ID (exact match, then longest prefix, then provider default). */
export function priceForModel(model: string): ModelPrice {
  const key = model.trim().toLowerCase();
  if (!key) return DEFAULT_PRICE;
  if (MODEL_PRICES[key]) return MODEL_PRICES[key];
  let bestKey = '';
  for (const k of Object.keys(MODEL_PRICES)) {
    if (key.startsWith(k) && k.length > bestKey.length) bestKey = k;
  }
  if (bestKey) return MODEL_PRICES[bestKey];
  if (key.includes('haiku')) return MODEL_PRICES['claude-haiku'];
  if (key.includes('sonnet')) return MODEL_PRICES['claude-sonnet'];
  if (key.includes('opus') || key.includes('claude')) return MODEL_PRICES['claude-opus'];
  if (key.includes('flash')) return MODEL_PRICES['gemini-2.5-flash'];
  if (key.includes('gemini')) return MODEL_PRICES.gemini;
  if (key.includes('gpt') || key.includes('codex') || /^o\d/.test(key)) return MODEL_PRICES.codex;
  return DEFAULT_PRICE;
}

/** Estimate USD cost for a single run based on input and output token counts. */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const inTok = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0);
  const outTok = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0);
  const p = priceForModel(model);
  const cost = (inTok / 1_000_000) * p.inputPer1M + (outTok / 1_000_000) * p.outputPer1M;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export interface UsageRecord {
  id: string;
  at: string;
  projectId?: string;
  taskId?: string;
  runnerId: AgentModelId;
  model: string;
  backend: AgentRunnerStatus['backend'];
  accountId?: string;
  memberId?: string;
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  costUsd: number;
  durationMs: number;
  ok: boolean;
  simulated?: boolean;
}

export interface UsageBucket {
  key: string;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  estimatedRuns: number;
}

export interface UsageSummary {
  totals: {
    runs: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    durationMs: number;
    estimatedRuns: number;
  };
  byModel: UsageBucket[];
  byAccount: UsageBucket[];
  byMember: UsageBucket[];
  byDay: UsageBucket[];
  pricingNote: string;
}

const USAGE_KEY = 'usageRecords';
export const MAX_USAGE_RECORDS = 5000;

const writeQueues = new WeakMap<Store, Promise<unknown>>();

/** Append a usage record to `ctx.store` settings, capped at the last 5,000 entries. */
export async function recordUsage(
  store: Store,
  input: Omit<UsageRecord, 'id' | 'at' | 'costUsd'> & { id?: string; at?: string; costUsd?: number }
): Promise<UsageRecord> {
  const rec: UsageRecord = {
    ...input,
    id: input.id ?? uid('use'),
    at: input.at ?? new Date().toISOString(),
    inputTokens: Math.max(0, Math.round(input.inputTokens)),
    outputTokens: Math.max(0, Math.round(input.outputTokens)),
    durationMs: Math.max(0, Math.round(input.durationMs)),
    costUsd: input.costUsd ?? estimateCostUsd(input.model, input.inputTokens, input.outputTokens),
  };
  const prev = writeQueues.get(store) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      const existing = (await store.getSetting<UsageRecord[]>(USAGE_KEY)) ?? [];
      const updated = [...existing, rec].slice(-MAX_USAGE_RECORDS);
      await store.setSetting(USAGE_KEY, updated);
    });
  writeQueues.set(store, next);
  await next;
  return rec;
}

/** Parse a `since` query parameter: ISO timestamp/date, epoch ms, or relative shorthand like `7d` / `30d`. */
export function parseSince(raw?: string): number | undefined {
  if (!raw?.trim()) return undefined;
  const v = raw.trim();
  const rel = v.match(/^(\d+)([dhm])$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const mult = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000;
    return Date.now() - n * mult;
  }
  if (/^\d{10,13}$/.test(v)) {
    const num = Number(v);
    return v.length === 10 ? num * 1000 : num;
  }
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Read stored usage records with optional project and time filters. */
export async function listUsage(store: Store, filter?: { projectId?: string; since?: string | number }): Promise<UsageRecord[]> {
  const all = (await store.getSetting<UsageRecord[]>(USAGE_KEY)) ?? [];
  const sinceMs = typeof filter?.since === 'number' ? filter.since : parseSince(filter?.since);
  return all.filter((r) => {
    if (filter?.projectId && r.projectId !== filter.projectId) return false;
    if (sinceMs !== undefined) {
      const t = Date.parse(r.at);
      if (!Number.isFinite(t) || t < sinceMs) return false;
    }
    return true;
  });
}

function addBucket(map: Map<string, UsageBucket>, key: string, rec: UsageRecord) {
  let b = map.get(key);
  if (!b) {
    b = { key, runs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, durationMs: 0, estimatedRuns: 0 };
    map.set(key, b);
  }
  b.runs += 1;
  b.inputTokens += rec.inputTokens;
  b.outputTokens += rec.outputTokens;
  b.totalTokens += rec.inputTokens + rec.outputTokens;
  b.costUsd = Math.round((b.costUsd + rec.costUsd) * 1_000_000) / 1_000_000;
  b.durationMs += rec.durationMs;
  if (rec.estimated) b.estimatedRuns += 1;
}

/** Aggregate usage records into totals and breakdowns by model, account, member, and day. */
export function aggregateUsage(records: UsageRecord[]): UsageSummary {
  const totals = {
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    durationMs: 0,
    estimatedRuns: 0,
  };
  const byModel = new Map<string, UsageBucket>();
  const byAccount = new Map<string, UsageBucket>();
  const byMember = new Map<string, UsageBucket>();
  const byDay = new Map<string, UsageBucket>();

  for (const r of records) {
    totals.runs += 1;
    totals.inputTokens += r.inputTokens;
    totals.outputTokens += r.outputTokens;
    totals.totalTokens += r.inputTokens + r.outputTokens;
    totals.costUsd = Math.round((totals.costUsd + r.costUsd) * 1_000_000) / 1_000_000;
    totals.durationMs += r.durationMs;
    if (r.estimated) totals.estimatedRuns += 1;

    addBucket(byModel, r.model || r.runnerId, r);
    addBucket(byAccount, r.accountId || 'machine', r);
    addBucket(byMember, r.memberId || 'workspace', r);
    const day = (r.at || '').slice(0, 10) || 'unknown';
    addBucket(byDay, day, r);
  }

  const byTokensDesc = (a: UsageBucket, b: UsageBucket) => b.totalTokens - a.totalTokens || b.runs - a.runs;
  const byDayAsc = (a: UsageBucket, b: UsageBucket) => a.key.localeCompare(b.key);

  return {
    totals,
    byModel: [...byModel.values()].sort(byTokensDesc),
    byAccount: [...byAccount.values()].sort(byTokensDesc),
    byMember: [...byMember.values()].sort(byTokensDesc),
    byDay: [...byDay.values()].sort(byDayAsc),
    pricingNote: 'Cost figures are estimates based on editable per-1M-token rates. Token counts marked estimated use character length.',
  };
}
