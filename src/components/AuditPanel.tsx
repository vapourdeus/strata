import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';

interface AuditRow {
  id: string;
  timestamp: number;
  actorId: string | null;
  actorName: string | null;
  action: string;
  collection: string | null;
  entityId: string | null;
  projectId: string | null;
  detail: string | null;
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not load audit log.');

function formatTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

const inputCls =
  'h-8 px-2.5 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong';
const ghostBtn =
  'h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40 shrink-0';

/** Owner-only audit log viewer for Settings. */
export function AuditPanel() {
  const [items, setItems] = useState<AuditRow[]>([]);
  const [actor, setActor] = useState('');
  const [projectId, setProjectId] = useState('');
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (before?: number, append = false) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (actor.trim()) params.set('actor', actor.trim());
        if (projectId.trim()) params.set('projectId', projectId.trim());
        if (before) params.set('before', String(before));
        const res = await api<{ items: AuditRow[] }>(`/api/audit?${params.toString()}`);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setHasMore(res.items.length === 50);
      } catch (e) {
        setError(errText(e));
      } finally {
        setLoading(false);
      }
    },
    [actor, projectId]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const oldest = items.length ? items[items.length - 1].timestamp : undefined;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <input
          className={`${inputCls} flex-1 min-w-[140px]`}
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          placeholder="Filter by actor"
          aria-label="Filter by actor"
        />
        <input
          className={`${inputCls} flex-1 min-w-[140px]`}
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          placeholder="Filter by project ID"
          aria-label="Filter by project ID"
        />
        <button type="button" className={ghostBtn} disabled={loading} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5">{error}</p>}

      {!loading && items.length === 0 && !error && (
        <p className="text-[12.5px] text-muted">No audit events recorded yet.</p>
      )}

      {items.length > 0 && (
        <div className="rounded-[10px] border border-hairline divide-y divide-[var(--border-hairline)]">
          {items.map((row) => (
            <div key={row.id} className="px-3 py-2 text-[12px] flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-primary">{row.action}</span>
                  {row.collection && <span className="text-muted font-mono text-[11px]">{row.collection}</span>}
                  {row.entityId && <span className="text-secondary font-mono text-[11px] truncate max-w-[180px]">{row.entityId}</span>}
                </div>
                <div className="text-muted text-[11.5px] flex items-center gap-2 flex-wrap">
                  <span>{row.actorName || row.actorId || 'System'}</span>
                  {row.projectId && <span className="font-mono">{row.projectId}</span>}
                  {row.detail && <span className="truncate max-w-[260px]">{row.detail}</span>}
                </div>
              </div>
              <span className="text-[11px] text-muted tabular-nums shrink-0">{formatTime(row.timestamp)}</span>
            </div>
          ))}
        </div>
      )}

      {hasMore && oldest && (
        <div className="flex justify-center">
          <button type="button" className={ghostBtn} disabled={loading} onClick={() => void load(oldest, true)}>
            {loading ? 'Loading...' : 'Load older events'}
          </button>
        </div>
      )}
    </div>
  );
}
