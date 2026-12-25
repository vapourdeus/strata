import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ExternalLink,
  FileDiff,
  Files,
  GitBranch,
  GitPullRequest,
  Globe,
  History,
  Kanban,
  Link2,
  RefreshCw,
  SquareTerminal,
  X,
} from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { AgentThread, ModuleId, TaskItem } from '../types/strata';
import { api, ApiError, post, wsUrl } from '../lib/api';
import { DiffBody } from './DiffDrawer';
import { PreviewPanel, resolvePreviewUrl, type PreviewSnapshot } from './PreviewPanel';
import { RunTimeline } from './RunTimeline';

type SurfaceId = 'browser' | 'terminal' | 'files' | 'diff' | 'pr' | 'timeline' | 'linked';

const SURFACES: { id: SurfaceId; label: string; key: string; icon: typeof Globe }[] = [
  { id: 'browser', label: 'Browser', key: 'B', icon: Globe },
  { id: 'terminal', label: 'Terminal', key: 'T', icon: SquareTerminal },
  { id: 'files', label: 'Files', key: 'F', icon: Files },
  { id: 'diff', label: 'Diff', key: 'D', icon: FileDiff },
  { id: 'pr', label: 'Pull request', key: 'P', icon: GitPullRequest },
  { id: 'timeline', label: 'Run timeline', key: 'R', icon: History },
  { id: 'linked', label: 'Linked items', key: 'L', icon: Link2 },
];

interface GitState {
  branch?: string;
  base?: string;
  pr: TaskItem['pr'] | null;
  fileCount: number;
  additions: number;
  deletions: number;
  uncommitted: number;
}

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const ghostBtn =
  'h-7 px-2.5 rounded-[6px] border border-hairline text-[12px] text-secondary hover:text-primary hover:border-strong cursor-pointer disabled:opacity-40 inline-flex items-center gap-1.5 shrink-0';
const inputCls =
  'w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong';

/** Right-hand panel beside an agent thread: browser, terminal, files, diff, pull request and linked items, plus git actions. */
export const SurfacePanel: React.FC<{
  thread: AgentThread;
  onClose: () => void;
  onNavigate: (mod: ModuleId, itemId?: string) => void;
}> = ({ thread, onClose, onNavigate }) => {
  const [surface, setSurface] = useState<SurfaceId | null>(null);
  const [git, setGit] = useState<GitState | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const hasWorktree = !!(thread.linkedTaskId && thread.branch);

  const loadGit = useCallback(async (isCancelled?: () => boolean) => {
    if (!hasWorktree) return;
    try {
      const next = await api<GitState>(`/api/threads/${encodeURIComponent(thread.id)}/git`);
      if (isCancelled?.()) return;
      setGit(next);
      setGitError(null);
    } catch (e) {
      if (isCancelled?.()) return;
      setGitError(errMsg(e));
    }
  }, [thread.id, hasWorktree]);

  useEffect(() => {
    let cancelled = false;
    setGit(null);
    setGitError(null);
    setNotice(null);
    void loadGit(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadGit]);

  useEffect(() => {
    setSurface(null);
  }, [thread.id]);

  const gitAction = async (action: 'push' | 'pull' | 'pr') => {
    setBusy(action);
    setNotice(null);
    try {
      await post(`/api/threads/${encodeURIComponent(thread.id)}/git`, { action });
      setNotice(action === 'push' ? 'Pushed.' : action === 'pull' ? 'Up to date with the base branch.' : 'Pull request ready.');
      await loadGit();
    } catch (e) {
      setNotice(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  // Single-key shortcuts on the picker, ignored while typing.
  useEffect(() => {
    if (surface) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"]')) return;
      const hit = SURFACES.find((s) => s.key.toLowerCase() === e.key.toLowerCase());
      if (hit && (hit.id === 'browser' || hit.id === 'linked' || (hit.id === 'timeline' && !!thread.linkedTaskId) || hasWorktree)) {
        e.preventDefault();
        setSurface(hit.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [surface, hasWorktree, thread.linkedTaskId]);

  const current = SURFACES.find((s) => s.id === surface);

  return (
    <aside className="w-[min(560px,45%)] min-w-[320px] h-full border-l border-hairline bg-surface flex flex-col overflow-hidden shrink-0">
      <div className="h-11 px-3 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {surface && (
            <button type="button" onClick={() => setSurface(null)} aria-label="All surfaces" className="text-muted hover:text-primary cursor-pointer">
              <ArrowLeft className="w-4 h-4" strokeWidth={1.5} />
            </button>
          )}
          <span className="text-[13px] font-medium text-primary truncate">{current?.label ?? 'Surfaces'}</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close panel" className="text-muted hover:text-primary cursor-pointer">
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      {hasWorktree && (
        <div className="px-3 py-2 border-b border-hairline flex flex-wrap items-center gap-2 text-[12px] shrink-0">
          <span className="inline-flex items-center gap-1 font-mono text-secondary min-w-0 truncate">
            <GitBranch className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            {git?.branch ?? thread.branch}
          </span>
          {git?.pr?.url && (
            <a href={git.pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-secondary hover:text-primary">
              <GitPullRequest className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span className="tabular-nums">#{git.pr.number}</span>
            </a>
          )}
          {git && (
            <button type="button" onClick={() => setSurface('diff')} className="inline-flex items-center gap-1.5 text-secondary hover:text-primary cursor-pointer">
              <span>Changes</span>
              <span className="font-mono tabular-nums">+{git.additions.toLocaleString()}</span>
              <span className="font-mono tabular-nums text-muted">-{git.deletions.toLocaleString()}</span>
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className={ghostBtn} disabled={!!busy} onClick={() => gitAction('pull')}>
            <ArrowDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            {busy === 'pull' ? 'Pulling' : 'Pull'}
          </button>
          <button type="button" className={ghostBtn} disabled={!!busy} onClick={() => gitAction('push')}>
            <ArrowUp className="w-3.5 h-3.5" strokeWidth={1.5} />
            {busy === 'push' ? 'Pushing' : 'Push'}
          </button>
          <button type="button" className={ghostBtn} onClick={() => void loadGit()} aria-label="Refresh git status">
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          {(notice || gitError) && <p className="w-full text-[12px] text-muted">{notice || gitError}</p>}
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!surface && (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6">
            <p className="text-[13px] text-primary">Open a surface</p>
            <div className="w-full max-w-[300px] space-y-0.5">
              {SURFACES.map((s) => {
                const disabled = s.id !== 'browser' && s.id !== 'linked' && !(s.id === 'timeline' && !!thread.linkedTaskId) && !hasWorktree;
                const Icon = s.icon;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSurface(s.id)}
                    className="w-full h-8 px-2 rounded-[6px] flex items-center gap-2.5 text-[13px] text-secondary hover:text-primary hover-surface cursor-pointer disabled:opacity-40 disabled:cursor-default"
                  >
                    <Icon className="w-4 h-4" strokeWidth={1.5} />
                    <span className="flex-1 text-left">{s.label}</span>
                    <kbd className="w-5 h-5 rounded-[4px] bg-canvas border border-hairline text-[11px] text-muted flex items-center justify-center">{s.key}</kbd>
                  </button>
                );
              })}
            </div>
            {!hasWorktree && <p className="text-[12px] text-muted text-center">Dispatch this thread as a task to get a branch, terminal and files.</p>}
          </div>
        )}
        {surface === 'browser' && <BrowserSurface thread={thread} />}
        {surface === 'terminal' && <TerminalSurface threadId={thread.id} />}
        {surface === 'files' && <FilesSurface threadId={thread.id} />}
        {surface === 'diff' && thread.linkedTaskId && <DiffBody taskId={thread.linkedTaskId} />}
        {surface === 'pr' && <PullRequestSurface git={git} busy={busy === 'pr'} onOpen={() => gitAction('pr')} />}
        {surface === 'timeline' && <RunTimeline taskId={thread.linkedTaskId} />}
        {surface === 'linked' && (
          <div className="p-4 space-y-2">
            {thread.linkedTaskId ? (
              <button type="button" onClick={() => onNavigate('tasks', thread.linkedTaskId)} className={ghostBtn}>
                <Kanban className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="font-mono">{thread.linkedTaskId}</span>
              </button>
            ) : (
              <p className="text-[12.5px] text-muted">Nothing is linked to this thread yet.</p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};

const BrowserSurface: React.FC<{ thread: AgentThread }> = ({ thread }) => {
  const targetId = thread.linkedTaskId ?? `main:${thread.projectId}`;
  const [address, setAddress] = useState('');
  const [src, setSrc] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const editingRef = useRef(false);

  // Follow the running preview until the person types their own address.
  useEffect(() => {
    if (src) return;
    let active = true;
    const check = () =>
      api<{ preview: PreviewSnapshot | null }>(`/api/previews/${encodeURIComponent(targetId)}`)
        .then((r) => {
          if (!active) return;
          if (r.preview?.state === 'running') {
            const nextUrl = resolvePreviewUrl(r.preview);
            if (nextUrl) {
              setSrc(nextUrl);
              if (!editingRef.current) setAddress(nextUrl);
            }
          }
        })
        .catch(() => undefined);
    void check();
    const t = setInterval(check, 2000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [targetId, src]);

  const go = () => {
    const v = address.trim();
    if (!v) {
      setSrc('');
      setUrlError(null);
      return;
    }
    if (v.startsWith('/') && !v.startsWith('//')) {
      setUrlError(null);
      setAddress(v);
      setSrc(v);
      return;
    }
    const candidate = /^https?:\/\//i.test(v) ? v : `http://${v}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError('Only http and https addresses are supported.');
        return;
      }
      setUrlError(null);
      setAddress(parsed.toString());
      setSrc(parsed.toString());
    } catch {
      setUrlError('Enter a valid address.');
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="p-2 border-b border-hairline flex items-center gap-2">
        <input
          className={inputCls}
          value={address}
          placeholder="localhost:5173"
          onFocus={() => {
            editingRef.current = true;
          }}
          onBlur={() => {
            editingRef.current = false;
          }}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && go()}
          aria-label="Address"
        />
        {src && (
          <>
            <button type="button" onClick={() => setSrc('')} className={ghostBtn}>
              Preview
            </button>
            <a href={src} target="_blank" rel="noreferrer" className={ghostBtn} aria-label="Open in a new tab">
              <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
            </a>
          </>
        )}
      </div>
      {urlError && <p className="px-3 py-1.5 text-[12px] text-muted border-b border-hairline">{urlError}</p>}
      {src ? (
        <iframe
          key={src}
          src={src}
          title="Browser"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          className="flex-1 w-full bg-white"
        />
      ) : (
        <div className="p-4">
          <PreviewPanel projectId={thread.projectId} taskId={thread.linkedTaskId} label="Start preview" />
        </div>
      )}
    </div>
  );
};

function readXtermTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const isDark = document.documentElement.classList.contains('dark');
  return {
    background: v('--bg-canvas', isDark ? '#0a0a0b' : '#fafafa'),
    foreground: v('--text-primary', isDark ? '#ededef' : '#121215'),
    cursor: v('--text-primary', isDark ? '#ededef' : '#121215'),
    cursorAccent: v('--bg-canvas', isDark ? '#0a0a0b' : '#fafafa'),
    selectionBackground: v('--bg-selected', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(0, 0, 0, 0.12)'),
    black: isDark ? '#141416' : '#121215',
    brightBlack: v('--text-muted', isDark ? '#62626b' : '#868690'),
    white: v('--text-secondary', isDark ? '#9898a2' : '#56565f'),
    brightWhite: v('--text-primary', isDark ? '#ededef' : '#121215'),
    magenta: v('--accent', isDark ? '#7c66dc' : '#654dc4'),
  };
}

const TerminalSurface: React.FC<{ threadId: string }> = ({ threadId }) => {
  const [mode, setMode] = useState<'connecting' | 'live' | 'exited' | 'fallback'>('connecting');
  const [sessionKey, setSessionKey] = useState(0);
  const [streamOut, setStreamOut] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setMode('connecting');
    setStreamOut('');
  }, [threadId]);

  useEffect(() => {
    if (mode === 'fallback') return;
    const container = containerRef.current;
    if (!container) return;
    let active = true;
    let opened = false;
    setMode('connecting');

    const cs = getComputedStyle(document.documentElement);
    const fontFamily = cs.getPropertyValue('--font-mono').trim() || "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
    const term = new Terminal({
      cursorBlink: true,
      fontFamily,
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: readXtermTheme(),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    try {
      fitAddon.fit();
    } catch {
      /* container not measured yet */
    }
    termRef.current = term;

    const sock = new WebSocket(wsUrl(`/ws/terminal/${encodeURIComponent(threadId)}`));
    wsRef.current = sock;

    const sendResize = () => {
      if (sock.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        sock.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };

    const dataDisp = term.onData((data) => {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        sendResize();
      } catch {
        /* ignore resize errors while unmounting */
      }
    });
    ro.observe(container);

    const mo = new MutationObserver(() => {
      term.options.theme = readXtermTheme();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    sock.onmessage = (ev) => {
      if (!active) return;
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string; message?: string; code?: number };
        if (msg.type === 'ready') {
          opened = true;
          setMode('live');
          try {
            fitAddon.fit();
          } catch {
            /* ignore */
          }
          sendResize();
          term.focus();
        } else if (msg.type === 'data' && msg.data) {
          term.write(msg.data);
        } else if (msg.type === 'error' && msg.message) {
          term.writeln(`\r\n\x1b[2m${msg.message}\x1b[0m`);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[2m[Shell exited with code ${msg.code ?? 0}]\x1b[0m`);
          setMode('exited');
        }
      } catch {
        /* ignore malformed frame */
      }
    };
    sock.onerror = () => {
      if (active && !opened) setMode('fallback');
    };
    sock.onclose = () => {
      if (active && !opened) setMode('fallback');
    };

    return () => {
      active = false;
      dataDisp.dispose();
      ro.disconnect();
      mo.disconnect();
      sock.close();
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
    };
  }, [threadId, sessionKey, mode === 'fallback']);

  useEffect(() => {
    if (mode === 'fallback') bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [streamOut, mode]);

  const sendInterrupt = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'signal', signal: 'SIGINT' }));
    }
  };

  const runFallbackCommand = async () => {
    const cmd = command.trim();
    if (!cmd) return;
    if (cmd === 'clear') {
      setStreamOut('');
      setCommand('');
      setHistoryIdx(-1);
      return;
    }
    setHistory((h) => [...h, cmd]);
    setCommand('');
    setHistoryIdx(-1);

    if (running) return;
    setRunning(true);
    setStreamOut((prev) => `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}$ ${cmd}\n`);
    try {
      const res = await post<{ code: number; output: string }>(`/api/threads/${encodeURIComponent(threadId)}/exec`, { command: cmd });
      if (!mountedRef.current) return;
      setStreamOut((prev) => `${prev}${res.output}${res.code !== 0 ? `\nExit ${res.code}\n` : ''}`.slice(-200_000));
    } catch (e) {
      if (!mountedRef.current) return;
      setStreamOut((prev) => `${prev}${errMsg(e)}\n`.slice(-200_000));
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  };

  const recall = (dir: 1 | -1) => {
    if (!history.length) return;
    const next = historyIdx === -1 ? (dir === -1 ? history.length - 1 : -1) : historyIdx + dir;
    if (next < 0 || next >= history.length) {
      setHistoryIdx(-1);
      setCommand('');
      return;
    }
    setHistoryIdx(next);
    setCommand(history[next]);
  };

  if (mode !== 'fallback') {
    return (
      <div className="flex-1 min-h-0 flex flex-col bg-canvas font-mono text-[12px]">
        <div className="px-3 py-1.5 border-b border-hairline flex items-center justify-between gap-2 text-[11px] text-muted shrink-0">
          <span>{mode === 'live' ? 'Interactive shell' : mode === 'exited' ? 'Shell exited' : 'Connecting shell...'}</span>
          <div className="flex items-center gap-1.5">
            {mode === 'live' && (
              <button type="button" onClick={sendInterrupt} className="px-1.5 py-0.5 rounded border border-hairline hover:border-strong text-secondary hover:text-primary cursor-pointer">
                Ctrl+C
              </button>
            )}
            {mode === 'exited' && (
              <button
                type="button"
                onClick={() => setSessionKey((k) => k + 1)}
                className="px-1.5 py-0.5 rounded border border-hairline hover:border-strong text-secondary hover:text-primary cursor-pointer"
              >
                Restart
              </button>
            )}
            <button
              type="button"
              onClick={() => termRef.current?.clear()}
              className="px-1.5 py-0.5 rounded border border-hairline hover:border-strong text-secondary hover:text-primary cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
        <div ref={containerRef} className="flex-1 min-h-0 p-2 overflow-hidden" />
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-canvas font-mono text-[12px]">
      <div className="px-3 py-1.5 border-b border-hairline flex items-center justify-between gap-2 text-[11px] text-muted">
        <span>Command runner (60s limit)</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setStreamOut('');
              setHistoryIdx(-1);
            }}
            className="px-1.5 py-0.5 rounded border border-hairline hover:border-strong text-secondary hover:text-primary cursor-pointer"
          >
            Clear
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {!streamOut && <p className="text-muted">Runs in this task&apos;s worktree. Type a command and press Enter.</p>}
        {streamOut && <pre className="whitespace-pre-wrap break-all text-secondary leading-relaxed">{streamOut}</pre>}
        <div ref={bottomRef} />
      </div>
      <div className="p-2 border-t border-hairline flex items-center gap-2">
        <span className="text-muted">$</span>
        <input
          className="flex-1 bg-transparent outline-none text-primary placeholder:text-muted"
          value={command}
          disabled={running}
          placeholder={running ? 'Running' : 'npm test'}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runFallbackCommand();
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              recall(-1);
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              recall(1);
            }
          }}
          aria-label="Command"
          autoFocus
        />
      </div>
    </div>
  );
};

const FilesSurface: React.FC<{ threadId: string }> = ({ threadId }) => {
  const [files, setFiles] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<{ files: string[] }>(`/api/threads/${encodeURIComponent(threadId)}/files`)
      .then((r) => {
        if (active) setFiles(r.files);
      })
      .catch((e) => {
        if (active) setError(errMsg(e));
      });
    return () => {
      active = false;
    };
  }, [threadId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setContent(null);
    setError(null);
    api<{ content: string }>(`/api/threads/${encodeURIComponent(threadId)}/files/content?path=${encodeURIComponent(open)}`)
      .then((r) => {
        if (active) setContent(r.content);
      })
      .catch((e) => {
        if (active) setError(errMsg(e));
      });
    return () => {
      active = false;
    };
  }, [open, threadId]);

  if (open) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <button
          type="button"
          onClick={() => {
            setOpen(null);
            setError(null);
          }}
          className="px-3 py-2 border-b border-hairline text-left text-[12px] font-mono text-secondary hover:text-primary cursor-pointer truncate"
        >
          {open}
        </button>
        {error && <p className="p-3 text-[12.5px] text-muted">{error}</p>}
        {content !== null && <pre className="flex-1 overflow-auto p-3 text-[11.5px] leading-relaxed font-mono text-secondary bg-canvas">{content}</pre>}
      </div>
    );
  }

  const q = filter.trim().toLowerCase();
  const shown = (q ? files.filter((f) => f.toLowerCase().includes(q)) : files).slice(0, 500);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="p-2 border-b border-hairline">
        <input className={inputCls} value={filter} placeholder="Filter files" onChange={(e) => setFilter(e.target.value)} aria-label="Filter files" />
      </div>
      {error && <p className="p-3 text-[12.5px] text-muted">{error}</p>}
      <div className="flex-1 overflow-y-auto py-1">
        {shown.map((f) => (
          <button key={f} type="button" onClick={() => setOpen(f)} className="w-full px-3 py-1 text-left text-[12px] font-mono text-secondary hover:text-primary hover-surface cursor-pointer truncate">
            {f}
          </button>
        ))}
      </div>
    </div>
  );
};

const PullRequestSurface: React.FC<{ git: GitState | null; busy: boolean; onOpen: () => void }> = ({ git, busy, onOpen }) => {
  const pr = git?.pr;
  if (!pr) {
    return (
      <div className="p-4 space-y-3">
        <p className="text-[12.5px] text-secondary">No pull request yet. Opening one commits and pushes this branch, then moves the task to review.</p>
        <button type="button" onClick={onOpen} disabled={busy} className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
          {busy ? 'Opening' : 'Open pull request'}
        </button>
      </div>
    );
  }
  const rows: [string, string][] = [
    ['State', pr.merged ? 'Merged' : pr.state === 'closed' ? 'Closed' : 'Open'],
    ['Checks', pr.checksStatus === 'running' ? 'Running' : pr.checksStatus === 'failing' || !pr.checksPassing ? 'Failing' : 'Passing'],
    ['Approvals', String(pr.approvedBy.length)],
    ['Changes', `${git.fileCount} files, +${git.additions} -${git.deletions}`],
  ];
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] text-primary">
          <span className="tabular-nums text-muted">#{pr.number}</span> {pr.title}
        </p>
        {pr.url && (
          <a href={pr.url} target="_blank" rel="noreferrer" className={ghostBtn}>
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
            GitHub
          </a>
        )}
      </div>
      <dl className="rounded-[8px] border border-hairline divide-y divide-hairline text-[12px]">
        {rows.map(([k, v]) => (
          <div key={k} className="px-3 py-2 flex justify-between gap-3">
            <dt className="text-muted">{k}</dt>
            <dd className="text-secondary tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {pr.blockedReason && <p className="text-[12px] text-muted">{pr.blockedReason}</p>}
    </div>
  );
};
