import React, { useEffect, useRef, useState } from 'react';
import { FileCode, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';

interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

interface DiffPayload {
  base: string;
  branch: string;
  files: DiffFile[];
  diff: string;
}

export const DiffDrawer: React.FC<{
  taskId: string;
  taskTitle: string;
  onClose: () => void;
}> = ({ taskId, taskTitle, onClose }) => {
  const [range, setRange] = useState<string | null>(null);

  useEffect(() => {
    setRange(null);
  }, [taskId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Changes for ${taskId}`}
      className="fixed inset-0 z-50 bg-black/65 flex justify-end"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[780px] h-full bg-elevated border-l border-strong flex flex-col overflow-hidden"
      >
        <div className="h-12 px-5 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2">
            <FileCode className="w-4 h-4 text-secondary shrink-0" strokeWidth={1.5} />
            <span className="text-[13.5px] font-medium text-primary truncate">{taskTitle}</span>
            {range && <span className="text-[11.5px] font-mono text-muted shrink-0">{range}</span>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close diff" className="text-muted hover:text-primary cursor-pointer">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
        <DiffBody taskId={taskId} onLoaded={(d) => setRange(`${d.base}...${d.branch}`)} />
      </div>
    </div>
  );
};

/** Changed files and unified diff for a task branch; used by the drawer and the Diff surface. */
export const DiffBody: React.FC<{ taskId: string; onLoaded?: (d: DiffPayload) => void }> = ({ taskId, onLoaded }) => {
  const [data, setData] = useState<DiffPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api<DiffPayload>(`/api/tasks/${encodeURIComponent(taskId)}/diff`)
      .then((res) => {
        if (!active) return;
        setData(res);
        loadedRef.current?.(res);
      })
      .catch((e) => {
        if (active) setError(e instanceof ApiError ? e.message : (e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [taskId]);

  const lines = (data?.diff || '').split(/\r?\n/);

  return (
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading && <div className="text-[12.5px] text-muted">Loading changes...</div>}
          {error && <div className="text-[12.5px] text-red-400 border-l-2 border-red-400 pl-2.5">{error}</div>}
          {!loading && !error && data && (
            <>
              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-primary tabular-nums">
                  Changed files ({data.files.length})
                </div>
                {data.files.length === 0 ? (
                  <p className="text-[12.5px] text-muted">No file changes found compared to {data.base}.</p>
                ) : (
                  <div className="rounded-[8px] bg-surface border border-hairline divide-y divide-hairline">
                    {data.files.map((f) => (
                      <div key={f.path} className="px-3 py-2 flex items-center justify-between gap-3 text-[12px]">
                        <span className="font-mono text-primary truncate">{f.path}</span>
                        <span className="font-mono tabular-nums text-[11.5px] shrink-0 flex items-center gap-2">
                          <span className="text-secondary">+{f.additions}</span>
                          <span className="text-muted">-{f.deletions}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {data.diff.trim() && (
                <div className="rounded-[8px] bg-canvas border border-hairline overflow-x-auto">
                  <pre className="p-3 text-[11.5px] leading-relaxed font-mono">
                    {lines.map((line, i) => {
                      const cls = line.startsWith('+++') || line.startsWith('---')
                        ? 'text-muted font-medium'
                        : line.startsWith('@@')
                          ? 'text-accent'
                          : line.startsWith('+')
                            ? 'text-emerald-400 bg-emerald-500/5 block'
                            : line.startsWith('-')
                              ? 'text-red-400 bg-red-500/5 block'
                              : 'text-secondary block';
                      return (
                        <span key={i} className={cls}>
                          {line || ' '}
                          {'\n'}
                        </span>
                      );
                    })}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
  );
};
