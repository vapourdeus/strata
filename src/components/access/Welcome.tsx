import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Copy, Check, User, Users } from 'lucide-react';
import type { ProviderKey, ProviderStatus } from '../../types/strata';
import { accessApi } from '../../lib/access';
import { api, ApiError } from '../../lib/api';
import { ACCOUNTS_EVENT } from '../ModelMenu';
import { LogoMark } from '../LogoMark';
import { ProviderRow } from '../OnboardingModal';
import { AddressPicker } from './AddressPicker';

type Step = 'use' | 'team' | 'invite' | 'ai' | 'project';

export interface FirstProject {
  name: string;
  idea: string;
  guide: boolean;
}

/**
 * Onboarding after the owner signs up: solo or team, where the team opens Strata, AI accounts, and
 * the first project. Every choice can be changed later in Settings.
 */
export function Welcome({
  userName,
  initialMode = 'local',
  modeLocked = false,
  providers,
  onConnect,
  onDisconnect,
  onFinish,
  onImport,
  onExample,
}: {
  userName: string;
  initialMode?: 'local' | 'team' | 'public';
  modeLocked?: boolean;
  providers: ProviderStatus[];
  onConnect: (key: ProviderKey, secret?: string) => Promise<void>;
  onDisconnect: (key: ProviderKey) => Promise<void>;
  onFinish: (project: FirstProject) => Promise<void>;
  onImport: () => Promise<void>;
  onExample: () => Promise<void>;
}) {
  const [step, setStep] = useState<Step>('use');
  const [team, setTeam] = useState(initialMode === 'team' || initialMode === 'public');
  const [workspace, setWorkspace] = useState('');
  const [addressLocal, setAddressLocal] = useState(true);
  useEffect(() => {
    accessApi
      .address()
      .then((a) => setAddressLocal(a.isLocal))
      .catch(() => undefined);
  }, []);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [idea, setIdea] = useState('');
  const [guide, setGuide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const steps: Step[] = team ? ['use', 'team', 'invite', 'ai', 'project'] : ['use', 'ai', 'project'];
  const index = steps.indexOf(step);
  const go = (s: Step) => {
    setError(null);
    setStep(s);
  };
  const next = () => go(steps[Math.min(index + 1, steps.length - 1)]);
  const back = () => go(steps[Math.max(index - 1, 0)]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message || 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const [readyAccounts, setReadyAccounts] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const loadAccounts = () => {
      api<{ accounts: { provider: string; ready: boolean }[] }>('/api/ai-accounts')
        .then((r) => {
          if (active) setReadyAccounts(r.accounts.filter((a) => a.ready).map((a) => a.provider));
        })
        .catch(() => undefined);
    };
    loadAccounts();
    window.addEventListener(ACCOUNTS_EVENT, loadAccounts);
    return () => {
      active = false;
      window.removeEventListener(ACCOUNTS_EVENT, loadAccounts);
    };
  }, []);

  const AI_KEYS = new Set<ProviderKey>(['claude', 'codex', 'gemini']);
  const agents = providers.filter((p) => AI_KEYS.has(p.key));
  const connected = agents.filter((p) => p.connected || readyAccounts.includes(p.key)).length;
  const first = userName.split(/\s+/)[0] || 'there';

  return (
    <div className="min-h-screen bg-canvas flex flex-col">
      <header className="h-14 px-6 flex items-center justify-between border-b border-hairline">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <span className="text-[14px] font-medium text-primary">Strata</span>
        </div>
        <div className="flex items-center gap-1.5" aria-label={`Step ${index + 1} of ${steps.length}`}>
          {steps.map((s, i) => (
            <span key={s} className={`h-1 rounded-full transition-all ${i <= index ? 'w-6 bg-[var(--text-primary)]' : 'w-3 bg-subtle'}`} />
          ))}
        </div>
      </header>

      <main className="flex-1 flex items-start justify-center px-4 py-12">
        <div className="w-full max-w-[520px] space-y-6">
          {step === 'use' && (
            <Page
              title={`Welcome, ${first}`}
              sub={
                modeLocked
                  ? `Locked to ${initialMode === 'local' ? 'Just me' : 'With my team'} by STRATA_MODE on this server. Unset STRATA_MODE to switch.`
                  : 'How will you use Strata? You can change this any time in Settings.'
              }
            >
              <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Workspace mode">
                <Choice
                  active={!team}
                  disabled={modeLocked}
                  onClick={() => !modeLocked && setTeam(false)}
                  icon={<User className="w-4 h-4" strokeWidth={1.5} />}
                  title="Just me"
                  desc="Plan and build on your own with your AI agents."
                />
                <Choice
                  active={team}
                  disabled={modeLocked}
                  onClick={() => !modeLocked && setTeam(true)}
                  icon={<Users className="w-4 h-4" strokeWidth={1.5} />}
                  title="With my team"
                  desc="Invite people to design, plan and review together."
                />
              </div>
              <Footer>
                <span />
                <Primary busy={busy} onClick={() => void run(async () => {
                  const targetMode: 'local' | 'team' = team ? 'team' : 'local';
                  if (!modeLocked) {
                    await accessApi.workspace({ mode: targetMode });
                  }
                  next();
                })}>
                  Continue
                </Primary>
              </Footer>
            </Page>
          )}

          {step === 'team' && (
            <Page title="Set up your team space" sub="Strata handles accounts and invites. Getting your teammates to this computer or server is your network’s part.">
              <label className="block space-y-1.5">
                <span className="text-[12px] text-secondary">Workspace name</span>
                <input
                  autoFocus
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  placeholder="For example, Northwind studio"
                  className="w-full h-9 px-3 rounded-[8px] bg-surface border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong"
                />
              </label>
              <div className="space-y-2">
                <div className="text-[13px] font-medium text-primary">Where will your team open Strata?</div>
                <AddressPicker onSaved={(a) => setAddressLocal(a.isLocal)} />
              </div>
              <Footer>
                <Ghost onClick={back}>Back</Ghost>
                <Primary busy={busy} onClick={() => void run(async () => {
                  if (workspace.trim()) await accessApi.workspace({ name: workspace.trim() });
                  next();
                })}>
                  Continue
                </Primary>
              </Footer>
            </Page>
          )}

          {step === 'invite' && (
            <Page title="Invite your team" sub={addressLocal ? 'Your address is this computer only, so invite links would not open for anyone else.' : 'Send this link to a teammate. Each link works once and expires in 7 days.'}>
              {addressLocal ? (
                <div className="p-3.5 rounded-[10px] bg-surface border border-hairline text-[12.5px] text-secondary leading-relaxed">
                  Carry on and work solo for now. When your team can reach Strata, set the address in Settings and invite people from there.
                </div>
              ) : link ? (
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0 h-9 px-3 rounded-[8px] bg-surface border border-hairline font-mono text-[12px] text-primary flex items-center">
                    <span className="truncate">{link}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(link);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2500);
                    }}
                    className={`h-9 px-3 rounded-[8px] border text-[12px] flex items-center gap-1.5 cursor-pointer transition-colors ${
                      copied
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400 font-medium'
                        : 'border-hairline text-secondary hover:text-primary'
                    }`}
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.2} /> : <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => void run(async () => setLink((await accessApi.invite('member')).link))}
                  className="h-9 px-3.5 rounded-[8px] bg-surface border border-hairline hover:border-strong text-[13px] text-primary cursor-pointer"
                >
                  Create an invite link
                </button>
              )}
              <Footer>
                <Ghost onClick={back}>Back</Ghost>
                <Primary busy={busy} onClick={next}>
                  {link || addressLocal ? 'Continue' : 'Skip for now'}
                </Primary>
              </Footer>
            </Page>
          )}

          {step === 'ai' && (
            <Page title="Connect your AI" sub="Strata runs on the AI accounts you already pay for. Use a detected CLI session, sign in with OAuth, or add an API key.">
              <div className="rounded-[12px] bg-surface border border-hairline divide-y divide-[var(--border-hairline)]">
                {agents.length === 0 ? (
                  <div className="p-4 text-[12.5px] text-muted">Checking available AI providers...</div>
                ) : (
                  agents.map((p) => (
                    <ProviderRow
                      key={p.key}
                      status={readyAccounts.includes(p.key) ? { ...p, connected: true } : p}
                      providerKey={p.key}
                      name={p.name}
                      onConnect={onConnect}
                      onDisconnect={onDisconnect}
                    />
                  ))
                )}
              </div>
              <p className="text-[12px] text-muted tabular-nums">
                {connected ? `${connected} of ${agents.length} connected. One is enough to start.` : 'Without one, Strata still works, but the AI gives placeholder answers.'}
              </p>
              <Footer>
                <Ghost onClick={back}>Back</Ghost>
                <Primary busy={busy} onClick={next}>
                  {connected ? 'Continue' : 'Skip for now'}
                </Primary>
              </Footer>
            </Page>
          )}

          {step === 'project' && (
            <Page title="Start your first project" sub="Name it and describe the idea in a sentence or two. Strata puts it on a canvas as your first card.">
              <label className="block space-y-1.5">
                <span className="text-[12px] text-secondary">Project name</span>
                <input
                  autoFocus
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="For example, Habit tracker"
                  className="w-full h-9 px-3 rounded-[8px] bg-surface border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-[12px] text-secondary">The idea</span>
                <textarea
                  value={idea}
                  onChange={(e) => setIdea(e.target.value)}
                  rows={3}
                  placeholder="A habit tracker for students that nudges them to study a little every day"
                  className="w-full px-3 py-2 rounded-[8px] bg-surface border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong resize-none"
                />
              </label>
              <label className="flex items-center gap-2 text-[12.5px] text-secondary cursor-pointer select-none">
                <input type="checkbox" checked={guide} onChange={(e) => setGuide(e.target.checked)} className="accent-[var(--accent)]" />
                Walk me through it step by step
              </label>
              <Footer>
                <Ghost onClick={back}>Back</Ghost>
                <Primary
                  busy={busy}
                  disabled={!projectName.trim()}
                  onClick={() =>
                    void run(async () => {
                      await accessApi.workspace({ setupDone: true });
                      await onFinish({ name: projectName.trim(), idea: idea.trim(), guide });
                    })
                  }
                >
                  Create project
                </Primary>
              </Footer>
              <div className="pt-2 border-t border-hairline flex items-center gap-4 text-[12.5px]">
                <span className="text-muted">Or</span>
                <button
                  className="text-secondary hover:text-primary underline-offset-2 hover:underline cursor-pointer"
                  onClick={() => void run(async () => {
                    await accessApi.workspace({ setupDone: true });
                    await onImport();
                  })}
                >
                  Import an existing project
                </button>
                <button
                  className="text-secondary hover:text-primary underline-offset-2 hover:underline cursor-pointer"
                  onClick={() => void run(async () => {
                    await accessApi.workspace({ setupDone: true });
                    await onExample();
                  })}
                >
                  Open the example project
                </button>
              </div>
            </Page>
          )}

          {error && <p className="text-[12.5px] text-primary border-l-2 border-strong pl-2.5">{error}</p>}
        </div>
      </main>
    </div>
  );
}

function Page({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <section className="space-y-5">
      <div>
        <h1 className="text-[22px] font-medium text-primary">{title}</h1>
        <p className="text-[13.5px] text-secondary mt-1.5 leading-relaxed">{sub}</p>
      </div>
      {children}
    </section>
  );
}

function Choice({
  active,
  disabled,
  onClick,
  icon,
  title,
  desc,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onClick}
      className={`text-left p-4 rounded-[12px] border transition-colors space-y-2 ${
        active
          ? 'bg-selected border-strong'
          : disabled
            ? 'bg-surface border-hairline opacity-45 cursor-not-allowed'
            : 'bg-surface border-hairline hover:border-strong cursor-pointer'
      } ${disabled && active ? 'cursor-default' : ''}`}
    >
      <span className="flex items-center justify-between">
        <span className="w-8 h-8 rounded-[8px] bg-subtle border border-hairline flex items-center justify-center text-secondary">{icon}</span>
        {active && (
          <span className="inline-flex items-center gap-1.5">
            {disabled && <span className="text-[11px] text-muted">Locked</span>}
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
          </span>
        )}
      </span>
      <span className="block text-[14px] font-medium text-primary">{title}</span>
      <span className="block text-[12.5px] text-secondary leading-relaxed">{desc}</span>
    </button>
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="flex items-center justify-between pt-2">{children}</div>;

function Primary({ busy, disabled, onClick, children }: { busy: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button disabled={busy || disabled} onClick={onClick} className="h-9 px-4 rounded-[8px] btn-primary text-[13px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40">
      <span>{busy ? 'One moment' : children}</span>
      {!busy && <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
    </button>
  );
}

const Ghost = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button onClick={onClick} className="h-9 px-3 rounded-[8px] text-[13px] text-secondary hover:text-primary cursor-pointer">
    {children}
  </button>
);
