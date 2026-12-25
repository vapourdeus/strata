import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, GitBranch, RefreshCw, Trash2 } from 'lucide-react';
import type { Change, Project, ProviderStatus } from '../types/strata';
import { api, ApiError, post } from '../lib/api';
import { Section } from './ShareModal';

interface ProjectRepoPanelProps {
  project: Project;
  isOwner?: boolean;
  githubProvider?: ProviderStatus;
  onApplyChanges: (changes: Change[]) => void;
  onOpenConnectors: () => void;
}

const inputCls =
  'w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong';
const ghostBtn =
  'h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40 shrink-0';
const primaryBtn =
  'h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40 shrink-0';

export const ProjectRepoPanel: React.FC<ProjectRepoPanelProps> = ({
  project,
  isOwner = true,
  githubProvider,
  onApplyChanges,
  onOpenConnectors,
}) => {
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectMode, setConnectMode] = useState<'create' | 'link'>('create');
  const [repoName, setRepoName] = useState(project.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'strata-project');
  const [repoUrlInput, setRepoUrlInput] = useState('');
  const [previewCmd, setPreviewCmd] = useState(project.previewCommand ?? '');
  const [maxConcurrent, setMaxConcurrent] = useState<string>(String(project.maxConcurrentRuns ?? 2));
  const [envFiles, setEnvFiles] = useState<{ name: string; content: string }[]>([]);
  const [envName, setEnvName] = useState('.env');
  const [envContent, setEnvContent] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadEnv = useCallback(async () => {
    const res = await api<{ files: { name: string; content: string }[] }>(`/api/projects/${encodeURIComponent(project.id)}/env-files`).catch(() => ({ files: [] }));
    setEnvFiles(res.files);
  }, [project.id]);

  useEffect(() => {
    setPreviewCmd(project.previewCommand ?? '');
    setMaxConcurrent(String(project.maxConcurrentRuns ?? 2));
    setRepoName(project.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'strata-project');
    void loadEnv();
  }, [project.id, project.name, project.previewCommand, project.maxConcurrentRuns, loadEnv]);

  const githubReady = !!githubProvider?.connected;

  const handleConnectGitHub = async () => {
    setBusy('gh');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ project: Project; changes: Change[] }>(`/api/projects/${encodeURIComponent(project.id)}/github/connect`, {
        mode: connectMode,
        repoName: connectMode === 'create' ? repoName : undefined,
        repoUrl: connectMode === 'link' ? repoUrlInput : undefined,
        isPrivate: true,
      });
      if (res.changes?.length) onApplyChanges(res.changes);
      setConnectOpen(false);
      setNotice('Connected to GitHub.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handleSyncPrs = async () => {
    setBusy('sync');
    setError(null);
    setNotice(null);
    try {
      const res = await post<{ matched: number; changes: Change[] }>(`/api/projects/${encodeURIComponent(project.id)}/github/sync`, {});
      if (res.changes?.length) onApplyChanges(res.changes);
      setNotice(`Synced ${res.matched} pull request${res.matched === 1 ? '' : 's'}.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveMaxConcurrent = async () => {
    const parsed = Math.max(1, Math.min(20, Math.floor(Number(maxConcurrent) || 2)));
    setBusy('concurrent');
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ changes: Change[] }>(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        json: { maxConcurrentRuns: parsed },
      });
      if (res.changes?.length) onApplyChanges(res.changes);
      setMaxConcurrent(String(parsed));
      setNotice(`Saved concurrent run limit (${parsed}).`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handleSavePreviewCmd = async () => {
    setBusy('preview');
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ changes: Change[] }>(`/api/projects/${encodeURIComponent(project.id)}`, {
        method: 'PATCH',
        json: { previewCommand: previewCmd },
      });
      if (res.changes?.length) onApplyChanges(res.changes);
      setNotice('Saved start command.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveEnv = async () => {
    if (!envName.trim()) return;
    setBusy('env');
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ files: { name: string; content: string }[] }>(`/api/projects/${encodeURIComponent(project.id)}/env-files`, {
        method: 'PUT',
        json: { name: envName.trim(), content: envContent },
      });
      setEnvFiles(res.files);
      setEnvContent('');
      setNotice(`Saved ${envName.trim()}. It will be copied into every task worktree and never committed.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteEnv = async (name: string) => {
    setBusy(`del-${name}`);
    setError(null);
    try {
      const res = await api<{ files: { name: string; content: string }[] }>(
        `/api/projects/${encodeURIComponent(project.id)}/env-files?name=${encodeURIComponent(name)}`,
        { method: 'DELETE' }
      );
      setEnvFiles(res.files);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {error && <p className="text-[12.5px] text-red-400 border-l-2 border-red-400 pl-2.5">{error}</p>}
      {notice && <p className="text-[12.5px] text-secondary border-l-2 border-strong pl-2.5">{notice}</p>}

      <Section
        title={`Repository for ${project.name}`}
        hint="Every project is a git repository. Connect GitHub whenever you want pull requests and GitHub as the source of truth."
      >
        {project.repoUrl ? (
          <div className="p-3.5 rounded-[10px] bg-surface border border-hairline flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0 flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-secondary shrink-0" strokeWidth={1.5} />
              <a
                href={project.repoUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[12.5px] text-primary hover:underline truncate inline-flex items-center gap-1"
              >
                <span className="truncate">{project.repoUrl}</span>
                <ExternalLink className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              </a>
            </div>
            <button type="button" disabled={busy === 'sync'} onClick={() => void handleSyncPrs()} className={`${ghostBtn} inline-flex items-center gap-1.5`}>
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{busy === 'sync' ? 'Syncing...' : 'Sync PRs'}</span>
            </button>
          </div>
        ) : !githubReady ? (
          <div className="flex items-center gap-2">
            <button type="button" onClick={onOpenConnectors} className={primaryBtn}>
              Connect GitHub first
            </button>
            <span className="text-[12px] text-muted">Uses your gh CLI, personal token or GitHub OAuth app in Connectors.</span>
          </div>
        ) : (
          <div className="space-y-3">
            {!connectOpen ? (
              <button type="button" onClick={() => setConnectOpen(true)} className={primaryBtn}>
                Connect GitHub
              </button>
            ) : (
              <div className="p-3.5 rounded-[10px] bg-surface border border-hairline space-y-3">
                <div className="inline-flex rounded-[7px] bg-canvas border border-hairline p-0.5 text-[12px]">
                  <button
                    type="button"
                    onClick={() => setConnectMode('create')}
                    className={`h-7 px-3 rounded-[5px] cursor-pointer ${connectMode === 'create' ? 'bg-selected text-primary font-medium' : 'text-muted hover:text-primary'}`}
                  >
                    Create private repo
                  </button>
                  <button
                    type="button"
                    onClick={() => setConnectMode('link')}
                    className={`h-7 px-3 rounded-[5px] cursor-pointer ${connectMode === 'link' ? 'bg-selected text-primary font-medium' : 'text-muted hover:text-primary'}`}
                  >
                    Link existing repo
                  </button>
                </div>

                {connectMode === 'create' ? (
                  <div className="space-y-1.5">
                    <label className="text-[11.5px] text-muted">New private repository name</label>
                    <input className={inputCls} value={repoName} onChange={(e) => setRepoName(e.target.value)} placeholder="my-project" />
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <label className="text-[11.5px] text-muted">Existing GitHub repository (owner/repo or URL)</label>
                    <input
                      className={inputCls}
                      value={repoUrlInput}
                      onChange={(e) => setRepoUrlInput(e.target.value)}
                      placeholder="https://github.com/owner/repo"
                    />
                    <p className="text-[11.5px] text-muted">
                      Paste an empty GitHub repo to push your local code and branches, or a repo with code to link a new project.
                    </p>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy === 'gh' || (connectMode === 'link' && !repoUrlInput.trim())}
                    onClick={() => void handleConnectGitHub()}
                    className={primaryBtn}
                  >
                    {busy === 'gh' ? 'Connecting...' : connectMode === 'create' ? 'Create and push' : 'Link and sync'}
                  </button>
                  <button type="button" onClick={() => setConnectOpen(false)} className={ghostBtn}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section
        title="Auto-run queue limit"
        hint="Maximum number of automatic agent runs that can execute at the same time in this project."
      >
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={20}
            disabled={!isOwner}
            aria-label="Max concurrent agent runs"
            value={maxConcurrent}
            onChange={(e) => setMaxConcurrent(e.target.value)}
            className="w-24 h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] font-mono tabular-nums text-primary outline-none focus:border-strong disabled:opacity-50"
          />
          {isOwner ? (
            <button
              type="button"
              disabled={busy === 'concurrent' || Number(maxConcurrent) === (project.maxConcurrentRuns ?? 2)}
              onClick={() => void handleSaveMaxConcurrent()}
              className={ghostBtn}
            >
              {busy === 'concurrent' ? 'Saving...' : 'Save'}
            </button>
          ) : (
            <span className="text-[12px] text-muted">Only the workspace owner can change this limit.</span>
          )}
        </div>
      </Section>

      <Section
        title="Preview start command"
        hint="Used by Preview when package.json has no dev or start script. Leave blank to auto-detect."
      >
        <div className="flex gap-2">
          <input
            className={`${inputCls} font-mono`}
            value={previewCmd}
            onChange={(e) => setPreviewCmd(e.target.value)}
            placeholder="For example: npm run dev or npx serve ."
          />
          <button
            type="button"
            disabled={busy === 'preview' || previewCmd === (project.previewCommand ?? '')}
            onClick={() => void handleSavePreviewCmd()}
            className={ghostBtn}
          >
            Save
          </button>
        </div>
      </Section>

      <Section
        title="Env files"
        hint="Copied into every task worktree and added to .git/info/exclude so secrets are never committed."
      >
        {envFiles.length > 0 && (
          <div className="rounded-[8px] bg-surface border border-hairline divide-y divide-hairline">
            {envFiles.map((f) => (
              <div key={f.name} className="px-3 py-2 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setEnvName(f.name);
                    setEnvContent(f.content);
                  }}
                  className="text-[12px] font-mono text-primary hover:underline cursor-pointer text-left truncate"
                >
                  {f.name}
                </button>
                <button
                  type="button"
                  disabled={busy === `del-${f.name}`}
                  onClick={() => void handleDeleteEnv(f.name)}
                  aria-label={`Remove ${f.name}`}
                  className="text-muted hover:text-primary cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="space-y-2">
          <input
            className={`${inputCls} font-mono`}
            value={envName}
            onChange={(e) => setEnvName(e.target.value)}
            placeholder=".env"
          />
          <textarea
            value={envContent}
            onChange={(e) => setEnvContent(e.target.value)}
            rows={4}
            placeholder="KEY=value"
            className="w-full p-2.5 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong resize-y"
          />
          <button type="button" disabled={busy === 'env' || !envName.trim()} onClick={() => void handleSaveEnv()} className={ghostBtn}>
            {busy === 'env' ? 'Saving...' : 'Save env file'}
          </button>
        </div>
      </Section>
    </div>
  );
};
