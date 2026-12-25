import React, { useEffect, useState } from 'react';
import { Check, ArrowRight, X, Workflow, Download, Kanban } from 'lucide-react';
import type { ProviderKey, ProviderStatus } from '../types/strata';
import { api, ApiError, post } from '../lib/api';
import { CopyField } from './ShareModal';
import { ACCOUNTS_EVENT } from './ModelMenu';

interface OnboardingModalProps {
  open: boolean;
  providers: ProviderStatus[];
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onDisconnect: (key: ProviderKey) => Promise<void>;
  onFinishPath: (path: 'canvas' | 'import' | 'sample', enableGuide: boolean, driveUrl: string) => void;
  onClose: () => void;
}

const SUBTITLES: Record<ProviderKey, string> = {
  claude: 'Signed-in Claude Code CLI session, or an Anthropic API key',
  codex: 'Signed-in Codex CLI session, or an OpenAI API key',
  gemini: 'Signed-in Gemini CLI session, or a Gemini API key',
  github: 'Repository scanning, branches, CI status and pull request merges',
  google: 'Two-way mirror between Strata Files and a Google Drive folder',
  microsoft: 'Two-way mirror between Strata Files and a SharePoint or OneDrive library',
};

export const ProviderRow: React.FC<{
  status: ProviderStatus | undefined;
  providerKey: ProviderKey;
  name: string;
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onDisconnect: (key: ProviderKey) => Promise<void>;
}> = ({ status, providerKey, name, onConnect, onDisconnect }) => {
  const [busy, setBusy] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [authTab, setAuthTab] = useState<'subscription' | 'api-key'>(providerKey === 'claude' || providerKey === 'codex' ? 'subscription' : 'api-key');
  const [accountLabel, setAccountLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [codexLogin, setCodexLogin] = useState<{ accountId: string; state: 'waiting' | 'done' | 'failed'; url?: string; code?: string; error?: string } | null>(null);
  const [claudeLogin, setClaudeLogin] = useState<{ accountId: string; state: 'waiting' | 'done' | 'failed'; url?: string; error?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = !!status?.connected || codexLogin?.state === 'done' || claudeLogin?.state === 'done';
  const canCli = !!status?.cliDetected;
  const canOauth = !!status?.oauthConfigured;
  const supportsSub = providerKey === 'claude' || providerKey === 'codex';
  const label = connected ? 'Connected' : canCli ? 'Use CLI session' : canOauth ? 'Sign in' : supportsSub ? 'Sign in / API key' : providerKey === 'github' ? 'Add token' : 'Add API key';

  useEffect(() => {
    if (!codexLogin || codexLogin.state !== 'waiting') return;
    const t = setInterval(async () => {
      const l = await api<{ state: 'idle' | 'waiting' | 'done' | 'failed'; url?: string; code?: string; error?: string }>(`/api/ai-accounts/${codexLogin.accountId}/codex-login`).catch(() => null);
      if (l && l.state !== 'waiting' && l.state !== 'idle') {
        setCodexLogin((cur) => (cur ? { ...cur, ...l, state: l.state as 'done' | 'failed' } : null));
        if (l.state === 'done') {
          window.dispatchEvent(new Event(ACCOUNTS_EVENT));
          setKeyOpen(false);
        }
      }
    }, 2000);
    return () => clearInterval(t);
  }, [codexLogin]);

  useEffect(() => {
    if (!claudeLogin || claudeLogin.state !== 'waiting') return;
    const t = setInterval(async () => {
      const l = await api<{ state: 'idle' | 'waiting' | 'done' | 'failed'; url?: string; error?: string }>(`/api/ai-accounts/${claudeLogin.accountId}/claude-login`).catch(() => null);
      if (l) {
        if (l.url && l.url !== claudeLogin.url) {
          setClaudeLogin((cur) => (cur ? { ...cur, url: l.url } : null));
        }
        if (l.state !== 'waiting' && l.state !== 'idle') {
          setClaudeLogin((cur) => (cur ? { ...cur, ...l, state: l.state as 'done' | 'failed' } : null));
          if (l.state === 'done') {
            window.dispatchEvent(new Event(ACCOUNTS_EVENT));
            setKeyOpen(false);
          }
        }
      }
    }, 2000);
    return () => clearInterval(t);
  }, [claudeLogin]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setKeyOpen(false);
      setSecret('');
      setAccountLabel('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startSubscriptionConnect = async () => {
    setBusy(true);
    setError(null);
    try {
      if (providerKey === 'codex') {
        const created = await post<{ account: { id: string } }>('/api/ai-accounts', {
          provider: 'codex',
          kind: 'codex-home',
          label: accountLabel.trim() || undefined,
          personal: false,
        });
        const l = await post<{ state: 'waiting' | 'done' | 'failed'; url?: string; code?: string; error?: string }>(`/api/ai-accounts/${created.account.id}/codex-login`);
        setCodexLogin({ accountId: created.account.id, ...l });
        window.dispatchEvent(new Event(ACCOUNTS_EVENT));
      } else if (providerKey === 'claude') {
        if (secret.trim()) {
          await post('/api/ai-accounts', {
            provider: 'claude',
            kind: 'claude-token',
            label: accountLabel.trim() || undefined,
            secret: secret.trim(),
            personal: false,
          });
          window.dispatchEvent(new Event(ACCOUNTS_EVENT));
          setKeyOpen(false);
          setSecret('');
          setAccountLabel('');
        } else {
          const created = await post<{ account: { id: string } }>('/api/ai-accounts', {
            provider: 'claude',
            kind: 'claude-token',
            label: accountLabel.trim() || undefined,
            personal: false,
          });
          const l = await post<{ state: 'waiting' | 'done' | 'failed'; url?: string; error?: string }>(`/api/ai-accounts/${created.account.id}/claude-login`);
          setClaudeLogin({ accountId: created.account.id, ...l });
          window.dispatchEvent(new Event(ACCOUNTS_EVENT));
        }
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const needsSecret = !connected && !canCli && !canOauth;
  const secretOnly = providerKey === 'google' || providerKey === 'microsoft';

  return (
    <div className="p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-primary">{name}</div>
          <div className="text-[12px] text-muted mt-0.5">{status?.detail || SUBTITLES[providerKey]}</div>
        </div>
        {!connected && status?.syncFolder ? (
          <span className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 bg-subtle text-primary border border-hairline">
            <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Ready</span>
          </span>
        ) : !connected && needsSecret && secretOnly ? (
          <a
            href={providerKey === 'google' ? 'https://www.google.com/drive/download/' : 'https://www.microsoft.com/microsoft-365/onedrive/download'}
            target="_blank"
            rel="noreferrer"
            className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 bg-subtle text-primary border border-hairline hover:border-strong"
          >
            {providerKey === 'google' ? 'Get Drive for desktop' : 'Get OneDrive'}
          </a>
        ) : connected ? (
          <button
            onClick={() => void act(() => onDisconnect(providerKey))}
            disabled={busy}
            title="Disconnect"
            className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer bg-subtle text-primary border border-hairline hover:border-strong disabled:opacity-40"
          >
            <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2} />
            <span>Connected</span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            {canCli && !secretOnly && (
              <button
                type="button"
                onClick={() => setKeyOpen((v) => !v)}
                disabled={busy}
                className="h-8 px-2.5 rounded-[8px] text-[12px] text-secondary hover:text-primary border border-hairline hover:border-strong cursor-pointer disabled:opacity-40"
              >
                {supportsSub ? 'OAuth / API key' : 'API key'}
              </button>
            )}
            <button
              type="button"
              aria-label={`${label} for ${name}`}
              onClick={() => (needsSecret ? setKeyOpen((v) => !v) : void act(() => onConnect(providerKey)))}
              disabled={busy || (needsSecret && secretOnly)}
              className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer btn-primary disabled:opacity-40"
            >
              <span>{busy ? 'Connecting' : needsSecret && secretOnly ? 'Needs OAuth app' : label}</span>
            </button>
          </div>
        )}
      </div>
      {keyOpen && !secretOnly && (
        <div className="space-y-2.5 pt-1">
          {supportsSub && (
            <div className="inline-flex rounded-[7px] bg-canvas border border-hairline p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setAuthTab('subscription')}
                className={`h-6 px-2.5 rounded-[5px] cursor-pointer ${authTab === 'subscription' ? 'bg-selected text-primary font-medium' : 'text-muted hover:text-primary'}`}
              >
                {providerKey === 'codex' ? 'ChatGPT OAuth sign-in' : 'Claude subscription'}
              </button>
              <button
                type="button"
                onClick={() => setAuthTab('api-key')}
                className={`h-6 px-2.5 rounded-[5px] cursor-pointer ${authTab === 'api-key' ? 'bg-selected text-primary font-medium' : 'text-muted hover:text-primary'}`}
              >
                API key
              </button>
            </div>
          )}

          {supportsSub && authTab === 'subscription' ? (
            <div className="space-y-2">
              <input
                value={accountLabel}
                onChange={(e) => setAccountLabel(e.target.value)}
                placeholder={`Label, e.g. My ${providerKey === 'codex' ? 'ChatGPT' : 'Claude'} or Company ${providerKey === 'codex' ? 'ChatGPT' : 'Claude'}`}
                className="w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
              />
              {providerKey === 'codex' ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startSubscriptionConnect()}
                    className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {busy ? 'Starting OAuth sign-in...' : 'Sign in with ChatGPT OAuth'}
                  </button>
                  {codexLogin?.state === 'waiting' && (
                    <div className="space-y-1.5 text-[12px] text-secondary">
                      {codexLogin.url ? (
                        <>
                          <div>
                            Open{' '}
                            <a href={codexLogin.url} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
                              {codexLogin.url}
                            </a>{' '}
                            and enter this code:
                          </div>
                          {codexLogin.code && <CopyField value={codexLogin.code} />}
                        </>
                      ) : (
                        <div>Starting ChatGPT sign-in...</div>
                      )}
                    </div>
                  )}
                  {codexLogin?.state === 'failed' && <div className="text-[12px] text-red-400">{codexLogin.error}</div>}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startSubscriptionConnect()}
                    className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {busy ? 'Starting Claude sign-in...' : 'Sign in with Claude in browser'}
                  </button>
                  {claudeLogin?.state === 'waiting' && claudeLogin.url && (
                    <div className="space-y-1.5 text-[12px] text-secondary">
                      <div>
                        Open{' '}
                        <a href={claudeLogin.url} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2 font-medium">
                          Claude sign-in page
                        </a>
                        , approve access, and paste the authorization code below.
                      </div>
                    </div>
                  )}
                  {claudeLogin?.state === 'failed' && <div className="text-[12px] text-secondary">{claudeLogin.error}</div>}
                  <div className="flex gap-2">
                    <input
                      type={claudeLogin?.state === 'waiting' ? 'text' : 'password'}
                      autoComplete="off"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      placeholder={claudeLogin?.state === 'waiting' ? 'Paste authorization code here' : 'Or paste token from claude setup-token'}
                      className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
                    />
                    <button
                      type="button"
                      disabled={busy || !secret.trim()}
                      onClick={async () => {
                        if (!secret.trim()) return;
                        setBusy(true);
                        setError(null);
                        try {
                          const val = secret.trim();
                          if (claudeLogin?.accountId && claudeLogin.state === 'waiting' && !/^sk-ant-oat/i.test(val)) {
                            await post(`/api/ai-accounts/${claudeLogin.accountId}/claude-code`, { code: val });
                          } else if (claudeLogin?.accountId) {
                            await post(`/api/ai-accounts/${claudeLogin.accountId}/token`, { secret: val });
                          } else {
                            await post('/api/ai-accounts', {
                              provider: 'claude',
                              kind: 'claude-token',
                              label: accountLabel.trim() || undefined,
                              secret: val,
                              personal: false,
                            });
                          }
                          setClaudeLogin((cur) => (cur ? { ...cur, state: 'done' } : { accountId: 'saved', state: 'done' }));
                          setSecret('');
                          setKeyOpen(false);
                          window.dispatchEvent(new Event(ACCOUNTS_EVENT));
                        } catch (e) {
                          setError(e instanceof ApiError ? e.message : (e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                    >
                      {claudeLogin?.state === 'waiting' ? 'Submit code' : 'Save token'}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (secret.trim()) void act(() => onConnect(providerKey, secret.trim()));
              }}
              className="flex gap-2"
            >
              <input
                autoFocus
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={providerKey === 'github' ? 'GitHub personal access token' : `${name} API key`}
                className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
              />
              <button type="submit" disabled={busy || !secret.trim()} className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
                Save
              </button>
            </form>
          )}
        </div>
      )}
      {error && <div className="text-[12px] text-red-400">{error}</div>}
    </div>
  );
};

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  providers,
  onConnect,
  onDisconnect,
  onFinishPath,
  onClose,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [driveUrl, setDriveUrl] = useState('');
  const [guideEnabled, setGuideEnabled] = useState(true);

  if (!open) return null;

  const byKey = (k: ProviderKey) => providers.find((p) => p.key === k);
  const connectedAgentsCount = (['claude', 'codex', 'gemini'] as const).filter((k) => byKey(k)?.connected).length;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-[600px] rounded-[16px] bg-elevated border border-strong overflow-hidden">
        {/* Top bar with Strata mark + step dots */}
        <div className="px-6 py-4 border-b border-hairline flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-[6px] bg-accent flex items-center justify-center">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M2 4.5L8 2L14 4.5L8 7L2 4.5Z" fill="white" />
                <path
                  d="M2 8L8 10.5L14 8"
                  stroke="white"
                  strokeOpacity="0.8"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M2 11.2L8 13.7L14 11.2"
                  stroke="white"
                  strokeOpacity="0.55"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <span className="text-[14px] font-medium text-primary">Strata setup</span>
            <span className="text-[12px] text-muted">· Step {step} of 3</span>
          </div>

          <button
            onClick={onClose}
            className="text-[12px] text-muted hover:text-primary flex items-center gap-1 cursor-pointer"
          >
            <span>Skip</span>
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* STEP 1: One-click OAuth agent connections */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-[18px] font-medium text-primary">Connect your AI accounts</h2>
                <p className="text-[13px] text-secondary mt-1 leading-relaxed">
                  Strata detects signed-in Claude, Codex and Gemini CLIs on your computer, or lets you sign in directly with a Claude or ChatGPT subscription or API key. You can manage multiple accounts later in Settings.
                </p>
              </div>

              <div className="divide-y divide-hairline rounded-[12px] bg-surface border border-hairline overflow-hidden">
                {(
                  [
                    ['claude', 'Claude'],
                    ['codex', 'ChatGPT / Codex'],
                    ['gemini', 'Gemini'],
                  ] as const
                ).map(([key, name]) => (
                  <ProviderRow key={key} providerKey={key} name={name} status={byKey(key)} onConnect={onConnect} onDisconnect={onDisconnect} />
                ))}
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[12px] text-muted">
                  {connectedAgentsCount} of 3 providers signed in
                </span>
                <button
                  onClick={() => setStep(2)}
                  className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Continue</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: Connect GitHub & Cloud Storage */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-[18px] font-medium text-primary">Connect repos and cloud files</h2>
                <p className="text-[13px] text-secondary mt-1 leading-relaxed">
                  Link GitHub for pull requests and direct merges, and mirror a Google Drive or SharePoint folder into your Files tab. You can change these anytime in Connectors.
                </p>
              </div>

              <div className="divide-y divide-hairline rounded-[12px] bg-surface border border-hairline overflow-hidden">
                <ProviderRow providerKey="github" name="GitHub" status={byKey('github')} onConnect={onConnect} onDisconnect={onDisconnect} />
                <ProviderRow providerKey="google" name="Google Drive" status={byKey('google')} onConnect={onConnect} onDisconnect={onDisconnect} />
                <ProviderRow providerKey="microsoft" name="SharePoint / OneDrive" status={byKey('microsoft')} onConnect={onConnect} onDisconnect={onDisconnect} />
                <div className="p-4">
                  <input
                    value={driveUrl}
                    onChange={(e) => setDriveUrl(e.target.value)}
                    placeholder="Optional: paste a Google Drive or SharePoint folder URL to mirror"
                    className="w-full h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  onClick={() => setStep(1)}
                  className="h-9 px-3 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer"
                >
                  Back
                </button>
                <button
                  onClick={() => setStep(3)}
                  className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Continue</span>
                  <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Choose starting workflow + Interactive Walkthrough toggle */}
          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h2 className="text-[18px] font-medium text-primary">How do you want to start?</h2>
                <p className="text-[13px] text-secondary mt-1 leading-relaxed">
                  Pick a starting point. The question mark at the bottom of the sidebar opens a guided walkthrough any time.
                </p>
              </div>

              <div className="space-y-2.5">
                {[
                  {
                    id: 'canvas' as const,
                    title: 'Start a blank project on Canvas',
                    desc: 'An empty canvas for your idea. The guide shows you where to click and builds the first cards with you, then turns them into tasks.',
                    icon: <Workflow className="w-4 h-4 text-secondary" strokeWidth={1.5} />,
                  },
                  {
                    id: 'import' as const,
                    title: 'Import an existing repo and Claude or Codex chat',
                    desc: 'Scan your codebase into an interactive Floorplan map and migrate your existing conversation context in one prompt.',
                    icon: <Download className="w-4 h-4 text-secondary" strokeWidth={1.5} />,
                  },
                  {
                    id: 'sample' as const,
                    title: 'Open the example project',
                    desc: 'A filled-in canvas with notes, a wireframe and a chat to look around before you start your own.',
                    icon: <Kanban className="w-4 h-4 text-secondary" strokeWidth={1.5} />,
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => onFinishPath(opt.id, guideEnabled, driveUrl.trim())}
                    className="w-full text-left p-4 rounded-[12px] bg-surface border border-hairline hover:border-strong transition-colors flex items-start gap-3.5 cursor-pointer group"
                  >
                    <div className="w-8 h-8 rounded-[8px] bg-subtle border border-hairline flex items-center justify-center shrink-0 mt-0.5">
                      {opt.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-medium text-primary flex items-center justify-between">
                        <span>{opt.title}</span>
                        <ArrowRight
                          className="w-4 h-4 text-muted group-hover:text-primary transition-colors"
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className="text-[12.5px] text-secondary mt-1 leading-relaxed">{opt.desc}</p>
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-hairline">
                <label className="flex items-center gap-2 text-[12.5px] text-secondary cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={guideEnabled}
                    onChange={(e) => setGuideEnabled(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>Walk me through it step by step</span>
                </label>

                <button
                  onClick={() => setStep(2)}
                  className="h-8 px-3 rounded-[8px] text-[12.5px] text-secondary hover:text-primary cursor-pointer"
                >
                  Back
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
