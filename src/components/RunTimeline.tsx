import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatExactTime, formatRelativeTime } from '../lib/time';

type RunEventKind = 'started' | 'tool' | 'checklist' | 'files' | 'question' | 'error' | 'finished';

interface RunEvent {
  id: string;
  at: string;
  kind: RunEventKind;
  summary: string;
  detail?: string;
  files?: string[];
}

interface TaskRunTimeline {
  id: string;
  taskId: string;
  runnerId?: string;
  model?: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: 'running' | 'finished' | 'error';
  events: RunEvent[];
}

const KIND_LABEL: Record<RunEventKind, string> = {
  started: 'Started',
  tool: 'Tool',
  checklist: 'Checklist',
  files: 'Files',
  question: 'Question',
  error: 'Error',
  finished: 'Finished',
};

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

/** Per-run structured timeline shown in SurfacePanel for a task-linked thread. */
export const RunTimeline: React.FC<{ taskId?: string }> = ({ taskId }) => {
  const [runs, setRuns] = useState<TaskRunTimeline[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!taskId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ runs: TaskRunTimeline[] }>(`/api/tasks/${encodeURIComponent(taskId)}/runs`);
      setRuns(res.runs ?? []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!taskId) {
    return (
      <div className="p-4">
        <p className="text-[12.5px] text-muted">Link this thread to a task to see its per-run timeline.</p>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 py-2 border-b border-hairline flex items-center justify-between gap-2 text-[12px]">
        <span className="text-muted tabular-nums">
          {runs.length} {runs.length === 1 ? 'run' : 'runs'} recorded
        </span>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-7 px-2.5 rounded-[6px] border border-hairline text-[12px] text-secondary hover:text-primary hover:border-strong inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {error && <p className="text-[12px] text-primary border-l-2 border-strong pl-2">{error}</p>}
        {!loading && !error && runs.length === 0 && (
          <p className="text-[12.5px] text-muted">No run events recorded for {taskId} yet.</p>
        )}

        {runs.map((run) => (
          <div key={run.id} className="rounded-[10px] border border-hairline bg-canvas overflow-hidden">
            <div className="px-3 py-2 border-b border-hairline flex items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-primary font-medium truncate">{run.model || run.runnerId || 'Agent run'}</span>
                <span className="px-1.5 py-0.5 rounded-[4px] bg-subtle border border-hairline text-[11px] text-secondary capitalize">
                  {run.status}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11.5px] text-muted tabular-nums shrink-0">
                {run.durationMs !== undefined && <span>{formatDuration(run.durationMs)}</span>}
                <span title={formatExactTime(run.startedAt)}>{formatRelativeTime(run.startedAt)}</span>
              </div>
            </div>

            <ol className="divide-y divide-[var(--border-hairline)]">
              {run.events.map((ev) => (
                <li key={ev.id} className="px-3 py-2 space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-[12px]">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="text-[11px] text-muted shrink-0 w-16">{KIND_LABEL[ev.kind] ?? ev.kind}</span>
                      <span className="text-secondary leading-snug break-words">{ev.summary}</span>
                    </div>
                    <span className="text-[11px] text-muted tabular-nums shrink-0" title={formatExactTime(ev.at)}>
                      {formatRelativeTime(ev.at)}
                    </span>
                  </div>
                  {ev.detail && <p className="pl-[72px] text-[11.5px] text-muted leading-relaxed">{ev.detail}</p>}
                  {ev.files && ev.files.length > 0 && (
                    <div className="pl-[72px] flex flex-wrap gap-1 pt-0.5">
                      {ev.files.slice(0, 12).map((f) => (
                        <code key={f} className="px-1.5 py-0.5 rounded-[4px] bg-surface border border-hairline font-mono text-[11px] text-secondary">
                          {f}
                        </code>
                      ))}
                      {ev.files.length > 12 && (
                        <span className="text-[11px] text-muted tabular-nums">+{ev.files.length - 12} more</span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
};
