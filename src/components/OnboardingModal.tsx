import React, { useState } from 'react';
import { Check, ArrowRight, X, Workflow, Download, Plus, Copy } from 'lucide-react';
import type { AiAccountView, ProviderKey, ProviderStatus } from '../types/strata';

interface OnboardingModalProps {
  open: boolean;
  providers: ProviderStatus[];
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onDisconnect: (key: ProviderKey) => Promise<void>;
  onAddAccount: (key: ProviderKey, method: 'cli' | 'api-key', apiKey?: string) => Promise<void>;
  onRemoveAccount: (id: string) => Promise<void>;
  onFinishPath: (path: 'canvas' | 'import', enableGuide: boolean, driveUrl: string) => void;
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

const ProviderRow: React.FC<{
  status: ProviderStatus | undefined;
  providerKey: ProviderKey;
  name: string;
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onDisconnect: (key: ProviderKey) => Promise<void>;
}> = ({ status, providerKey, name, onConnect, onDisconnect }) => {
  const [busy, setBusy] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const connected = !!status?.connected;
  const canCli = !!status?.cliDetected;
  const canOauth = !!status?.oauthConfigured;
  const label = connected ? 'Connected' : canCli ? 'Use CLI session' : canOauth ? 'Sign in' : providerKey === 'github' ? 'Add token' : 'Add API key';

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setKeyOpen(false);
      setSecret('');
    } catch (e) {
      setError((e as Error).message);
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
            <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Connected</span>
          </button>
        ) : (
          <button
            onClick={() => (needsSecret ? setKeyOpen((v) => !v) : void act(() => onConnect(providerKey)))}
            disabled={busy || (needsSecret && secretOnly)}
            className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer btn-primary disabled:opacity-40"
          >
            <span>{busy ? 'Connecting' : needsSecret && secretOnly ? 'Needs OAuth app' : label}</span>
          </button>
        )}
      </div>
      {keyOpen && !secretOnly && (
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
      {error && <div className="text-[12px] text-secondary">{error}</div>}
    </div>
  );
};

const accountStatus = (a: AiAccountView) =>
  a.limitedUntil
    ? `At its usage limit until ${new Date(a.limitedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : a.method === 'api-key'
      ? `API key, ${a.keyHint ?? ''}`
      : a.signedIn
        ? 'CLI signed in'
        : 'Waiting for sign-in';

/** Claude, Codex or Gemini: the first CLI sign-in, plus any number of extra accounts. */
const AiProviderRow: React.FC<{
  status: ProviderStatus | undefined;
  providerKey: ProviderKey;
  name: string;
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onAddAccount: (key: ProviderKey, method: 'cli' | 'api-key', apiKey?: string) => Promise<void>;
  onRemoveAccount: (id: string) => Promise<void>;
}> = ({ status, providerKey, name, onConnect, onAddAccount, onRemoveAccount }) => {
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const accounts = status?.accounts ?? [];
  const canCli = !!status?.cliDetected;
  // Gemini's CLI keeps one sign-in per machine, so its extra accounts are API keys.
  const extraCli = canCli && providerKey !== 'gemini';

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setSecret('');
      setAdding(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-primary">{name}</div>
          <div className="text-[12px] text-muted mt-0.5">{status?.detail || SUBTITLES[providerKey]}</div>
        </div>
        {accounts.length === 0 && canCli ? (
          <button onClick={() => void act(() => onConnect(providerKey))} disabled={busy} className="h-8 px-3.5 rounded-[8px] text-[12px] font-medium shrink-0 cursor-pointer btn-primary disabled:opacity-40">
            {busy ? 'Connecting' : 'Use CLI session'}
          </button>
        ) : (
          <button
            onClick={() => setAdding((v) => !v)}
            className="h-8 px-3 rounded-[8px] text-[12px] shrink-0 flex items-center gap-1.5 cursor-pointer bg-subtle text-primary border border-hairline hover:border-strong"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{accounts.length ? 'Add account' : 'Add API key'}</span>
          </button>
        )}
      </div>

      {accounts.length > 0 && (
        <ul className="space-y-1.5">
          {accounts.map((a, i) => (
            <li key={a.id} className="px-3 py-2 rounded-[8px] bg-canvas border border-hairline space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-primary truncate">
                  {accounts.length > 1 && <span className="text-muted tabular-nums">{i + 1}. </span>}
                  {a.label}
                </span>
                <span className="flex items-center gap-3 shrink-0">
                  <span className="text-muted">{accountStatus(a)}</span>
                  <button onClick={() => void act(() => onRemoveAccount(a.id))} disabled={busy} className="text-muted hover:text-primary cursor-pointer">
                    Remove
                  </button>
                </span>
              </div>
              {a.signInCommand && !a.signedIn && (
                <div className="space-y-1">
                  <div className="text-[11.5px] text-muted">Run this in a terminal and sign in with the other account{providerKey === 'claude' ? ', then type /login' : ''}:</div>
                  <div className="flex gap-1.5">
                    <code className="flex-1 min-w-0 truncate px-2 py-1 rounded-[6px] bg-subtle font-mono text-[11px] text-primary">{a.signInCommand}</code>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(a.signInCommand!);
                        setCopiedId(a.id);
                      }}
                      aria-label="Copy command"
                      className="px-2 rounded-[6px] bg-subtle border border-hairline text-[11px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" strokeWidth={1.5} />
                      {copiedId === a.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <div className="space-y-2">
          {extraCli && (
            <button
              onClick={() => void act(() => onAddAccount(providerKey, 'cli'))}
              disabled={busy}
              className="w-full h-8 px-3 rounded-[8px] bg-subtle border border-hairline hover:border-strong text-[12px] text-primary text-left cursor-pointer disabled:opacity-40"
            >
              Sign in to another {name} account with the CLI
            </button>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (secret.trim()) void act(() => (accounts.length ? onAddAccount(providerKey, 'api-key', secret.trim()) : onConnect(providerKey, secret.trim())));
            }}
            className="flex gap-2"
          >
            <input
              autoFocus
              type="password"
              autoComplete="off"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={`${name} API key`}
              aria-label={`${name} API key`}
              className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
            />
            <button type="submit" disabled={busy || !secret.trim()} className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40">
              Save
            </button>
          </form>
        </div>
      )}
      {accounts.length > 1 && <div className="text-[11.5px] text-muted">When an account hits its usage limit, Strata moves on to the next one in this list.</div>}
      {error && <div className="text-[12px] text-secondary">{error}</div>}
    </div>
  );
};

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  providers,
  onConnect,
  onDisconnect,
  onAddAccount,
  onRemoveAccount,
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
            <span className="text-[14px] font-semibold text-primary">Strata setup</span>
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
                <h2 className="text-[18px] font-semibold text-primary">Connect your AI accounts</h2>
                <p className="text-[13px] text-secondary mt-1 leading-relaxed">
                  Strata uses the Claude, Codex and Gemini CLIs you are already signed in to, on your existing plans, or an API key. Add several accounts per provider and Strata switches when one runs out.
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
                  <AiProviderRow key={key} providerKey={key} name={name} status={byKey(key)} onConnect={onConnect} onAddAccount={onAddAccount} onRemoveAccount={onRemoveAccount} />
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
                <h2 className="text-[18px] font-semibold text-primary">Connect repos and cloud files</h2>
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
                <h2 className="text-[18px] font-semibold text-primary">How do you want to start?</h2>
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
