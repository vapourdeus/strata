import React, { useEffect, useState } from 'react';
import { ExternalLink, Play, Square, Terminal } from 'lucide-react';
import { api, ApiError, post } from '../lib/api';

export interface PreviewSnapshot {
  targetId: string;
  projectId: string;
  taskId?: string;
  state: 'starting' | 'running' | 'exited' | 'failed' | 'stopped';
  command: string;
  url?: string;
  localUrl?: string;
  proxyPath?: string;
  exitCode?: number | null;
  logs: string[];
}

export function isLocalBrowserHost(hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost'): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

export function resolvePreviewUrl(snap: PreviewSnapshot | null | undefined): string | undefined {
  if (!snap) return undefined;
  if (!isLocalBrowserHost() && snap.proxyPath) return snap.proxyPath;
  return snap.url || snap.proxyPath;
}

interface PreviewPanelProps {
  projectId: string;
  taskId?: string;
  label?: string;
  compact?: boolean;
}

export const PreviewPanel: React.FC<PreviewPanelProps> = ({
  projectId,
  taskId,
  label = 'Preview',
  compact = false,
}) => {
  const targetId = taskId ?? `main:${projectId}`;
  const [snap, setSnap] = useState<PreviewSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsCmd, setNeedsCmd] = useState(false);
  const [cmdInput, setCmdInput] = useState('');
  const [showLogs, setShowLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load any already-running preview for this target
  useEffect(() => {
    let active = true;
    setSnap(null);
    setError(null);
    setNeedsCmd(false);
    setShowLogs(false);
    api<{ preview: PreviewSnapshot | null }>(`/api/previews/${encodeURIComponent(targetId)}`)
      .then((res) => {
        if (active) setSnap(res.preview ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [targetId]);

  // Poll live status & logs while starting or running
  useEffect(() => {
    if (!snap || (snap.state !== 'starting' && snap.state !== 'running')) return;
    let active = true;
    const t = setInterval(async () => {
      const res = await api<{ preview: PreviewSnapshot | null }>(`/api/previews/${encodeURIComponent(targetId)}`).catch(() => null);
      if (active && res) setSnap(res.preview ?? null);
    }, 1200);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [snap?.state, targetId]);

  const start = async (command?: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await post<{ needsCommand?: boolean; prompt?: string; preview?: PreviewSnapshot }>('/api/previews/start', {
        projectId,
        ...(taskId ? { taskId } : {}),
        ...(command ? { command } : {}),
      });
      if (res.needsCommand) {
        setNeedsCmd(true);
      } else if (res.preview) {
        setNeedsCmd(false);
        setCmdInput('');
        setSnap(res.preview);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await post<{ preview: PreviewSnapshot | null }>(`/api/previews/${encodeURIComponent(targetId)}/stop`, {});
      setSnap(res.preview ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const isActive = snap && (snap.state === 'starting' || snap.state === 'running');
  const openUrl = resolvePreviewUrl(snap);
  const lastLogs = (snap?.logs ?? []).slice(-20);

  return (
    <div className={compact ? 'inline-flex flex-col gap-1.5' : 'space-y-2'}>
      <div className="flex items-center gap-2 flex-wrap">
        {!isActive ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void start()}
            className="h-8 px-3 rounded-[7px] bg-subtle border border-hairline hover:border-strong text-[12px] text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Play className="w-3 h-3" strokeWidth={1.8} />
            <span>{busy ? 'Starting...' : label}</span>
          </button>
        ) : (
          <>
            {openUrl ? (
              <a
                href={openUrl}
                target="_blank"
                rel="noreferrer"
                className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium inline-flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Open preview</span>
              </a>
            ) : (
              <span className="h-8 px-3 rounded-[7px] bg-surface border border-hairline text-[12px] text-secondary inline-flex items-center">
                Starting...
              </span>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void stop()}
              className="h-8 px-2.5 rounded-[7px] border border-hairline hover:border-strong text-[12px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Square className="w-3 h-3" strokeWidth={1.8} />
              <span>Stop</span>
            </button>
          </>
        )}

        {snap && (
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="h-8 px-2.5 rounded-[7px] border border-hairline text-[12px] text-muted hover:text-primary flex items-center gap-1 cursor-pointer"
          >
            <Terminal className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{showLogs ? 'Hide logs' : 'Logs'}</span>
          </button>
        )}

        {snap?.state === 'exited' && (
          <span className="text-[11.5px] font-mono text-muted">Exited with code {snap.exitCode ?? 0}</span>
        )}
        {snap?.state === 'failed' && (
          <span className="text-[11.5px] font-mono text-red-400">Failed (exit {snap.exitCode ?? 1})</span>
        )}
      </div>

      {needsCmd && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (cmdInput.trim()) void start(cmdInput.trim());
          }}
          className="p-3 rounded-[8px] bg-surface border border-hairline space-y-2"
        >
          <div className="text-[12px] font-medium text-primary">How do I start this app?</div>
          <div className="flex gap-2">
            <input
              autoFocus
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="For example: npm run dev, python app.py, or npx serve ."
              className="flex-1 h-8 px-2.5 rounded-[7px] bg-canvas border border-hairline font-mono text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
            />
            <button
              type="submit"
              disabled={busy || !cmdInput.trim()}
              className="h-8 px-3 rounded-[7px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
            >
              Save and start
            </button>
          </div>
        </form>
      )}

      {error && <div className="text-[12px] text-red-400">{error}</div>}

      {snap && (showLogs || snap.state === 'failed' || snap.state === 'exited' || (snap.state === 'starting' && snap.logs.length > 0)) && (
        <div className="rounded-[8px] bg-canvas border border-hairline p-2.5 max-h-[180px] overflow-y-auto">
          <div className="text-[10.5px] font-mono text-muted mb-1">{snap.command}</div>
          <pre className="text-[11px] font-mono text-secondary whitespace-pre-wrap leading-relaxed">
            {lastLogs.length ? lastLogs.join('\n') : 'Waiting for output...'}
          </pre>
        </div>
      )}
    </div>
  );
};
