import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, ApiError } from '../lib/api';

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

export interface UsageResponse {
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
  accountLabels?: Record<string, string>;
  memberNames?: Record<string, string>;
}

type RangeKey = '7d' | '30d' | 'all';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatUsd(n: number): string {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

const BarList: React.FC<{
  title: string;
  items: UsageBucket[];
  labelFor?: (key: string) => string;
}> = ({ title, items, labelFor }) => {
  if (!items.length) return null;
  const max = Math.max(1, ...items.map((i) => i.totalTokens));
  return (
    <section className="space-y-2.5">
      <h3 className="text-[13px] font-medium text-primary">{title}</h3>
      <div className="rounded-[10px] border border-hairline bg-surface divide-y divide-[var(--border-hairline)]">
        {items.map((item) => {
          const pct = Math.max(2, Math.round((item.totalTokens / max) * 100));
          const label = labelFor ? labelFor(item.key) : item.key;
          return (
            <div key={item.key} className="px-3.5 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-[12px]">
                <span className="text-primary truncate">{label}</span>
                <span className="text-muted tabular-nums shrink-0">
                  {item.runs} {item.runs === 1 ? 'run' : 'runs'} · {formatTokens(item.totalTokens)} tokens · {formatUsd(item.costUsd)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-subtle overflow-hidden">
                <div className="h-full bg-secondary rounded-full" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

/** Workspace usage and estimated cost panel rendered inside Settings. */
export const UsagePanel: React.FC<{ projectId?: string }> = ({ projectId }) => {
  const [range, setRange] = useState<RangeKey>('30d');
  const [data, setData] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (projectId) qs.set('projectId', projectId);
      if (range !== 'all') qs.set('since', range);
      const q = qs.toString();
      const res = await api<UsageResponse>(`/api/usage${q ? `?${q}` : ''}`);
      setData(res);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [projectId, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex rounded-[8px] border border-hairline bg-canvas p-0.5">
          {([
            ['7d', 'Last 7 days'],
            ['30d', 'Last 30 days'],
            ['all', 'All time'],
          ] as [RangeKey, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRange(key)}
              className={`h-7 px-2.5 rounded-[6px] text-[12px] cursor-pointer ${
                range === key ? 'bg-selected text-primary font-medium' : 'text-secondary hover:text-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          <span>Refresh</span>
        </button>
      </div>

      {error && <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5">{error}</p>}

      {totals && (
        <div className="grid grid-cols-3 gap-2.5">
          <div className="p-3 rounded-[10px] bg-surface border border-hairline space-y-1">
            <div className="text-[11.5px] text-muted">Runs</div>
            <div className="text-[16px] font-medium text-primary tabular-nums">{totals.runs.toLocaleString()}</div>
          </div>
          <div className="p-3 rounded-[10px] bg-surface border border-hairline space-y-1">
            <div className="text-[11.5px] text-muted">Tokens</div>
            <div className="text-[16px] font-medium text-primary tabular-nums">{formatTokens(totals.totalTokens)}</div>
            <div className="text-[11px] text-muted tabular-nums">
              {formatTokens(totals.inputTokens)} in · {formatTokens(totals.outputTokens)} out
            </div>
          </div>
          <div className="p-3 rounded-[10px] bg-surface border border-hairline space-y-1">
            <div className="text-[11.5px] text-muted">Estimated cost</div>
            <div className="text-[16px] font-medium text-primary tabular-nums">{formatUsd(totals.costUsd)}</div>
            {totals.estimatedRuns > 0 && (
              <div className="text-[11px] text-muted tabular-nums">
                {totals.estimatedRuns} {totals.estimatedRuns === 1 ? 'run' : 'runs'} estimated
              </div>
            )}
          </div>
        </div>
      )}

      {data && totals && totals.runs === 0 && (
        <p className="text-[12.5px] text-muted">No agent runs recorded in this period yet.</p>
      )}

      {data && (
        <>
          <BarList title="By model" items={data.byModel} />
          <BarList
            title="By account"
            items={data.byAccount}
            labelFor={(k) => data.accountLabels?.[k] ?? k}
          />
          <BarList
            title="By member"
            items={data.byMember}
            labelFor={(k) => data.memberNames?.[k] ?? k}
          />
          <BarList title="By day" items={data.byDay.slice(-14)} />
          <p className="text-[11.5px] text-muted leading-relaxed">{data.pricingNote}</p>
        </>
      )}
    </div>
  );
};
