import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, ExternalLink, MoreHorizontal, RefreshCw, Trash2, User, Users } from 'lucide-react';
import { api, ApiError, post } from '../lib/api';
import { CopyField } from './ShareModal';
import { ACCOUNTS_EVENT } from './ModelMenu';

type Provider = 'claude' | 'codex' | 'gemini';
type Kind = 'api-key' | 'claude-token' | 'codex-home';

interface AccountView {
  id: string;
  provider: Provider;
  kind: Kind;
  label: string;
  hint?: string;
  memberId?: string;
  limitedUntil?: number;
  ready: boolean;
}

interface LoginState {
  state: 'idle' | 'waiting' | 'done' | 'failed';
  accountId?: string;
  url?: string;
  code?: string;
  error?: string;
}

const PROVIDER_META: Record<Provider, { name: string; subtitle: string; subLabel: string; badge: string }> = {
  claude: {
    name: 'Anthropic',
    subtitle: 'Connect Claude subscriptions or Anthropic API keys for your agents.',
    subLabel: 'Claude subscription',
    badge: 'A\\',
  },
  codex: {
    name: 'OpenAI',
    subtitle: 'Connect ChatGPT / Codex subscriptions or OpenAI API keys.',
    subLabel: 'ChatGPT subscription',
    badge: 'OA',
  },
  gemini: {
    name: 'Google Gemini',
    subtitle: 'Connect Gemini API keys from Google AI Studio.',
    subLabel: 'API key',
    badge: 'G',
  },
};

const PROVIDERS: Provider[] = ['claude', 'codex', 'gemini'];
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** Paperclip-style AI accounts manager: clean provider cards, PKCE code exchange for Claude, device-auth for Codex, and per-account Permissions. */
export function AccountsPanel({
  isTeam,
  isOwner,
  memberNames,
  defaultName,
}: {
  isTeam: boolean;
  isOwner: boolean;
  memberNames: Record<string, string>;
  defaultName?: string;
}) {
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [usageByAccount, setUsageByAccount] = useState<Record<string, { runs: number; totalTokens: number }>>({});
  const [me, setMe] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Active sub-screen: null = provider overview list, 'connect' = Connect <Provider>, 'manage' = Permissions view
  const [view, setView] = useState<
    | { screen: 'list' }
    | { screen: 'connect'; provider: Provider; accountId?: string; useApiKey: boolean }
    | { screen: 'manage'; accountId: string }
  >({ screen: 'list' });

  // Connect screen fields
  const [connName, setConnName] = useState('');
  const [connPersonal, setConnPersonal] = useState(isTeam && !isOwner);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [claudeCode, setClaudeCode] = useState('');
  const [login, setLogin] = useState<LoginState>({ state: 'idle' });

  // Manage screen fields
  const [editLabel, setEditLabel] = useState('');

  const load = useCallback(async () => {
    const [r, u] = await Promise.all([
      api<{ accounts: AccountView[]; me: string }>('/api/ai-accounts'),
      api<{ byAccount?: { key: string; runs: number; totalTokens: number }[] }>('/api/usage').catch(() => null),
    ]);
    setAccounts(r.accounts);
    setMe(r.me);
    if (u?.byAccount) {
      const map: Record<string, { runs: number; totalTokens: number }> = {};
      for (const b of u.byAccount) map[b.key] = { runs: b.runs, totalTokens: b.totalTokens };
      setUsageByAccount(map);
    }
  }, []);

  useEffect(() => {
    void load().catch((e) => setError(errText(e)));
  }, [load]);

  // Return to list if the account being managed was removed
  useEffect(() => {
    if (view.screen === 'manage' && !accounts.some((a) => a.id === view.accountId)) {
      setView({ screen: 'list' });
    }
  }, [view, accounts]);

  // Auto-poll CLI sign-ins (Codex device-auth & Claude setup-token) while waiting on the connect screen
  useEffect(() => {
    if (view.screen !== 'connect' || !view.accountId || login.state !== 'waiting') return;
    if (view.provider !== 'codex' && view.provider !== 'claude') return;
    let active = true;
    const accountId = view.accountId;
    const endpoint = view.provider === 'claude' ? `/api/ai-accounts/${accountId}/claude-login` : `/api/ai-accounts/${accountId}/codex-login`;
    const t = setInterval(async () => {
      const l = await api<LoginState>(endpoint).catch(() => null);
      if (!active || !l) return;
      if (l.state === 'done') {
        setLogin(l);
        await load();
        if (!active) return;
        window.dispatchEvent(new Event(ACCOUNTS_EVENT));
        setView({ screen: 'list' });
      } else if (l.state === 'failed') {
        setLogin((cur) => ({ ...cur, ...l }));
      } else if (l.url || l.code) {
        setLogin((cur) => ({ ...cur, ...l }));
      }
    }, 2000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [view, login.state, load]);

  const openConnect = async (provider: Provider, existing?: AccountView) => {
    setError(null);
    setApiKeyInput('');
    setClaudeCode('');
    const useApiKey = provider === 'gemini' || existing?.kind === 'api-key';
    const fallbackName =
      existing?.label ??
      (defaultName ? `${defaultName} ${provider === 'codex' ? 'Codex' : provider === 'gemini' ? 'Gemini' : 'Claude'}` : PROVIDER_META[provider].name);
    setConnName(fallbackName);
    setConnPersonal(existing ? !!existing.memberId : isTeam && !isOwner);
    setLogin({ state: 'idle' });
    setView({ screen: 'connect', provider, accountId: existing?.id, useApiKey });

    if (existing && !useApiKey) {
      await triggerProviderSignIn(provider, existing.id);
    }
  };

  const triggerProviderSignIn = async (provider: Provider, accountId: string) => {
    setError(null);
    setLogin({ state: 'waiting', accountId });
    try {
      const endpoint = provider === 'claude' ? `/api/ai-accounts/${accountId}/claude-login` : `/api/ai-accounts/${accountId}/codex-login`;
      const l = await post<LoginState>(endpoint, {});
      setLogin({ ...l, accountId });
    } catch (e) {
      setLogin({ state: 'failed', accountId, error: errText(e) });
    }
  };

  const startOAuth = async () => {
    if (view.screen !== 'connect') return;
    setBusy(true);
    setError(null);
    try {
      let accountId = view.accountId ?? login.accountId;
      if (!accountId) {
        const r = await post<{ account: AccountView }>('/api/ai-accounts', {
          provider: view.provider,
          kind: view.provider === 'claude' ? 'claude-token' : 'codex-home',
          label: connName.trim() || undefined,
          personal: connPersonal,
        });
        accountId = r.account.id;
        setView((cur) => (cur.screen === 'connect' ? { ...cur, accountId } : cur));
        await load();
        window.dispatchEvent(new Event(ACCOUNTS_EVENT));
      }
      await triggerProviderSignIn(view.provider, accountId);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const submitClaudeCodeOrToken = async () => {
    if (view.screen !== 'connect' || !claudeCode.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const value = claudeCode.trim();
      let accountId = view.accountId ?? login.accountId;
      if (!accountId) {
        if (!/^sk-ant-oat/i.test(value)) {
          setError('Click Sign in to Claude first, then paste the authorization code here.');
          return;
        }
        const r = await post<{ account: AccountView }>('/api/ai-accounts', {
          provider: 'claude',
          kind: 'claude-token',
          label: connName.trim() || undefined,
          secret: value,
          personal: connPersonal,
        });
        accountId = r.account.id;
      } else if (login.state === 'waiting' && login.url && !/^sk-ant-oat/i.test(value)) {
        await post(`/api/ai-accounts/${accountId}/claude-code`, { code: value });
        if (connName.trim()) {
          await api(`/api/ai-accounts/${accountId}`, { method: 'PATCH', json: { label: connName.trim() } }).catch(() => undefined);
        }
      } else {
        await post(`/api/ai-accounts/${accountId}/token`, { secret: value });
        if (connName.trim()) {
          await api(`/api/ai-accounts/${accountId}`, { method: 'PATCH', json: { label: connName.trim() } }).catch(() => undefined);
        }
      }
      await load();
      window.dispatchEvent(new Event(ACCOUNTS_EVENT));
      setView({ screen: 'list' });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const verifyCodex = async () => {
    if (view.screen !== 'connect' || !view.accountId) return;
    setBusy(true);
    setError(null);
    try {
      const l = await api<LoginState>(`/api/ai-accounts/${view.accountId}/codex-login`);
      setLogin(l);
      await load();
      if (l.state === 'done') {
        window.dispatchEvent(new Event(ACCOUNTS_EVENT));
        setView({ screen: 'list' });
      } else {
        setError('Not connected yet. Finish signing in on OpenAI and enter the verification code, then click Verify connection.');
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveApiKey = async () => {
    if (view.screen !== 'connect' || !apiKeyInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await post('/api/ai-accounts', {
        provider: view.provider,
        kind: 'api-key',
        label: connName.trim() || undefined,
        secret: apiKeyInput.trim(),
        personal: connPersonal,
      });
      await load();
      window.dispatchEvent(new Event(ACCOUNTS_EVENT));
      setView({ screen: 'list' });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const removeAccount = async (id: string) => {
    setError(null);
    try {
      await api(`/api/ai-accounts/${id}`, { method: 'DELETE' });
      await load();
      window.dispatchEvent(new Event(ACCOUNTS_EVENT));
      if (view.screen !== 'list') setView({ screen: 'list' });
    } catch (e) {
      setError(errText(e));
    }
  };

  const updatePermissions = async (id: string, patch: { label?: string; personal?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/ai-accounts/${id}`, { method: 'PATCH', json: patch });
      await load();
      window.dispatchEvent(new Event(ACCOUNTS_EVENT));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  // --- Screen 2: Connect <Provider> (Paperclip-style) ---
  if (view.screen === 'connect') {
    const meta = PROVIDER_META[view.provider];
    const supportsSub = view.provider === 'claude' || view.provider === 'codex';
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-[7px] bg-surface border border-strong flex items-center justify-center text-[11px] font-mono font-semibold text-primary">
              {meta.badge}
            </div>
            <h3 className="text-[15px] font-medium text-primary">Connect {meta.name}</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setView({ screen: 'list' });
            }}
            className="text-[12.5px] text-secondary hover:text-primary cursor-pointer"
          >
            Cancel
          </button>
        </div>

        {error && <p className="text-[12.5px] text-red-400 border-l-2 border-red-400 pl-2.5">{error}</p>}

        <div className="space-y-1.5">
          <label className="text-[12px] text-secondary">Connection name</label>
          <input
            value={connName}
            onChange={(e) => setConnName(e.target.value)}
            placeholder={`For example: ${defaultName || 'Anan'} ${view.provider === 'codex' ? 'Codex' : 'Claude'}`}
            className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
        </div>

        {isTeam && (
          <div className="px-3.5 py-2.5 rounded-[9px] bg-surface border border-hairline flex items-center justify-between gap-3 text-[12.5px]">
            <span className="text-secondary">
              {connPersonal
                ? 'Personal connection. Only you can use this account.'
                : 'Connects for everyone in your team, available to all agents.'}
            </span>
            {isOwner && (
              <button
                type="button"
                onClick={() => setConnPersonal((v) => !v)}
                className="text-primary underline underline-offset-2 shrink-0 cursor-pointer"
              >
                Change
              </button>
            )}
          </div>
        )}

        {supportsSub && !view.useApiKey ? (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-2 pt-1">
              <div className="w-[180px] py-4 px-4 rounded-[10px] bg-surface border border-strong text-center space-y-1">
                <div className="text-[13.5px] font-medium text-primary">
                  {view.provider === 'claude' ? 'Claude' : 'ChatGPT'}
                </div>
                <div className="text-[11.5px] text-muted">Subscription</div>
              </div>
              <button
                type="button"
                onClick={() => setView({ ...view, useApiKey: true })}
                className="text-[12px] text-muted hover:text-primary underline underline-offset-2 cursor-pointer"
              >
                Use API key instead
              </button>
            </div>

            {view.provider === 'claude' ? (
              <div className="space-y-3">
                <div className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                  {login.state === 'idle' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void startOAuth()}
                      className="w-full h-9 rounded-[8px] btn-primary text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
                    >
                      {busy ? 'Starting Claude sign-in...' : 'Sign in to Claude'}
                    </button>
                  ) : login.state === 'failed' ? (
                    <div className="space-y-2.5">
                      <div className="text-[12.5px] text-secondary border-l-2 border-strong pl-2.5">{login.error}</div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void startOAuth()}
                        className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                      >
                        Start sign-in again
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="text-[12.5px] text-secondary">
                        {login.url ? (
                          <>
                            <a
                              href={login.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary underline underline-offset-2 inline-flex items-center gap-1 font-medium"
                            >
                              <span>Sign in to Claude</span>
                              <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                            </a>{' '}
                            then come back and enter the authorization code
                          </>
                        ) : (
                          <span>Starting Claude sign-in...</span>
                        )}
                      </div>
                      {login.code && <CopyField value={login.code} />}
                      <input
                        type="text"
                        autoComplete="off"
                        value={claudeCode}
                        onChange={(e) => setClaudeCode(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void submitClaudeCodeOrToken()}
                        placeholder="Paste authorization code here"
                        className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong"
                      />
                      <button
                        type="button"
                        disabled={busy || !claudeCode.trim()}
                        onClick={() => void submitClaudeCodeOrToken()}
                        className="w-full h-9 rounded-[8px] btn-primary text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
                      >
                        {busy ? 'Verifying code...' : 'Submit code'}
                      </button>
                    </>
                  )}
                </div>

                {login.state === 'waiting' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startOAuth()}
                    className="text-[12px] text-muted hover:text-primary underline underline-offset-2 cursor-pointer"
                  >
                    Start sign-in again
                  </button>
                )}

                {login.state !== 'waiting' && (
                  <div className="pt-1 space-y-2">
                    <div className="text-[11.5px] text-muted">
                      Or paste a token from <code className="font-mono text-secondary">claude setup-token</code>:
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        autoComplete="off"
                        value={claudeCode}
                        onChange={(e) => setClaudeCode(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void submitClaudeCodeOrToken()}
                        placeholder="sk-ant-oat..."
                        className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
                      />
                      <button
                        type="button"
                        disabled={busy || !claudeCode.trim()}
                        onClick={() => void submitClaudeCodeOrToken()}
                        className="h-8 px-3 rounded-[8px] bg-subtle border border-hairline hover:border-strong text-[12px] font-medium text-primary cursor-pointer disabled:opacity-40"
                      >
                        Save token
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
                {login.state === 'idle' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startOAuth()}
                    className="w-full h-9 rounded-[8px] btn-primary text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    {busy ? 'Starting OpenAI sign-in...' : 'Sign in to ChatGPT'}
                  </button>
                ) : login.state === 'failed' ? (
                  <div className="space-y-2.5">
                    <div className="text-[12.5px] text-red-400">{login.error}</div>
                    <button type="button" onClick={() => void startOAuth()} className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer">
                      Start sign-in again
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="text-[12.5px] text-secondary">
                      {login.url ? (
                        <>
                          Open{' '}
                          <a
                            href={login.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary underline underline-offset-2 inline-flex items-center gap-1 font-medium"
                          >
                            <span>OpenAI verification page</span>
                            <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                          </a>
                          , sign in, and enter this verification code:
                        </>
                      ) : (
                        'Starting device code sign-in...'
                      )}
                    </div>
                    {login.code && <CopyField value={login.code} />}
                    <p className="text-[11.5px] text-muted">
                      Device code sign-in for Codex must be enabled in your ChatGPT security settings.
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void verifyCodex()}
                        className="h-8 px-3 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer disabled:opacity-40"
                      >
                        {busy ? 'Checking...' : 'Verify connection'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void startOAuth()}
                        className="text-[12px] text-muted hover:text-primary underline underline-offset-2 cursor-pointer"
                      >
                        Start sign-in again
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 rounded-[10px] bg-surface border border-hairline space-y-3">
            {supportsSub && (
              <button
                type="button"
                onClick={() => setView({ ...view, useApiKey: false })}
                className="text-[12px] text-muted hover:text-primary underline underline-offset-2 cursor-pointer"
              >
                Use {view.provider === 'claude' ? 'Claude' : 'ChatGPT'} subscription instead
              </button>
            )}
            <input
              autoFocus
              type="password"
              autoComplete="off"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={`${meta.name} API key`}
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12.5px] text-primary placeholder:text-muted outline-none focus:border-strong"
            />
            <button
              type="button"
              disabled={busy || !apiKeyInput.trim()}
              onClick={() => void saveApiKey()}
              className="w-full h-9 rounded-[8px] btn-primary text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
            >
              {busy ? 'Saving...' : 'Connect API key'}
            </button>
          </div>
        )}
      </div>
    );
  }

  // --- Screen 3: Manage / Permissions (Paperclip screenshot 5) ---
  if (view.screen === 'manage') {
    const acct = accounts.find((a) => a.id === view.accountId);
    if (!acct) {
      return null;
    }
    const ownerName = acct.memberId ? memberNames[acct.memberId] || 'Personal' : 'Team';
    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setView({ screen: 'list' });
          }}
          className="text-[12px] text-muted hover:text-primary inline-flex items-center gap-1 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>All AI accounts</span>
        </button>

        {error && <p className="text-[12.5px] text-red-400 border-l-2 border-red-400 pl-2.5">{error}</p>}

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[8px] bg-surface border border-strong flex items-center justify-center text-[12px] font-mono font-semibold text-primary shrink-0">
              {PROVIDER_META[acct.provider].badge}
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-medium text-primary truncate">{acct.label}</div>
              <div className="text-[12px] text-secondary mt-0.5">
                {acct.ready ? 'Connected' : 'Not signed in'}
                {acct.hint ? ` · ${acct.hint}` : ''}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[12px] text-secondary">Display name</label>
          <div className="flex gap-2">
            <input
              value={editLabel}
              onChange={(e) => setEditLabel(e.target.value)}
              className="flex-1 h-8 px-3 rounded-[8px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none focus:border-strong"
            />
            <button
              type="button"
              disabled={busy || !editLabel.trim() || editLabel.trim() === acct.label}
              onClick={() => void updatePermissions(acct.id, { label: editLabel.trim() })}
              className="h-8 px-3 rounded-[8px] border border-hairline text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40"
            >
              Rename
            </button>
          </div>
        </div>

        {isTeam && (
          <div className="space-y-2">
            <div className="text-[12.5px] font-medium text-primary">Who can use this account</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void updatePermissions(acct.id, { personal: true })}
                className={`p-3 rounded-[9px] border text-left space-y-1 cursor-pointer ${
                  acct.memberId ? 'bg-selected border-strong' : 'bg-surface border-hairline hover:border-strong'
                }`}
              >
                <div className="flex items-center justify-between text-[12.5px] font-medium text-primary">
                  <span className="inline-flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5" strokeWidth={1.5} />
                    Just me
                  </span>
                  {acct.memberId && <Check className="w-3.5 h-3.5 text-accent" strokeWidth={2} />}
                </div>
                <div className="text-[11.5px] text-muted">Only {ownerName} can use this connection.</div>
              </button>
              <button
                type="button"
                disabled={busy || !isOwner}
                onClick={() => void updatePermissions(acct.id, { personal: false })}
                className={`p-3 rounded-[9px] border text-left space-y-1 cursor-pointer disabled:opacity-45 ${
                  !acct.memberId ? 'bg-selected border-strong' : 'bg-surface border-hairline hover:border-strong'
                }`}
              >
                <div className="flex items-center justify-between text-[12.5px] font-medium text-primary">
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" strokeWidth={1.5} />
                    Company shared
                  </span>
                  {!acct.memberId && <Check className="w-3.5 h-3.5 text-accent" strokeWidth={2} />}
                </div>
                <div className="text-[11.5px] text-muted">Available to everyone and all agents.</div>
              </button>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-hairline flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void openConnect(acct.provider, acct)}
            className="h-8 px-3 rounded-[8px] border border-hairline hover:border-strong text-[12px] text-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{acct.ready ? 'Reconnect' : 'Sign in'}</span>
          </button>
          <button
            type="button"
            onClick={() => void removeAccount(acct.id)}
            className="h-8 px-3 rounded-[8px] border border-hairline hover:border-red-500/60 text-[12px] text-red-400 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Remove account</span>
          </button>
        </div>
      </div>
    );
  }

  // --- Screen 1: Provider cards overview (Paperclip screenshot 3) ---
  return (
    <div className="space-y-4">
      {error && <p className="text-[12.5px] text-red-400 border-l-2 border-red-400 pl-2.5">{error}</p>}

      <p className="text-[12px] text-muted leading-relaxed">
        {isTeam ? 'Your own accounts run first, then shared team accounts' : 'Accounts run in the order listed'}, falling back to the sign-in on this computer. Switch accounts anytime from the model picker.
      </p>

      {PROVIDERS.map((p) => {
        const meta = PROVIDER_META[p];
        const list = accounts.filter((a) => a.provider === p);
        return (
          <div key={p} className="rounded-[12px] border border-hairline bg-surface/50 overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-3 border-b border-hairline">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-8 h-8 rounded-[7px] bg-elevated border border-hairline flex items-center justify-center text-[11px] font-mono font-semibold text-primary shrink-0">
                  {meta.badge}
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-primary">{meta.name}</div>
                  <div className="text-[11.5px] text-muted truncate">{meta.subtitle}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void openConnect(p)}
                className="h-8 px-3 rounded-[8px] bg-elevated border border-hairline hover:border-strong text-[12px] font-medium text-primary shrink-0 cursor-pointer"
              >
                Add account
              </button>
            </div>

            {list.length === 0 ? (
              <div className="px-4 py-3 text-[12px] text-muted">No accounts connected yet.</div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {list.map((a) => {
                  const who = a.memberId ? (a.memberId === me ? memberNames[me] || 'You' : memberNames[a.memberId] || 'Member') : 'Team';
                  const scopeLabel = a.memberId ? 'Personal' : 'Company shared';
                  const kindLabel = a.kind === 'api-key' ? 'API key' : meta.subLabel;
                  return (
                    <div key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-3 hover-surface">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`w-4 h-4 flex items-center justify-center shrink-0 ${a.ready ? 'text-emerald-400' : 'text-muted'}`}>
                          {a.ready ? <Check className="w-3.5 h-3.5" strokeWidth={2.2} /> : <span className="w-1.5 h-1.5 rounded-full bg-muted" />}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-primary truncate">{a.label}</div>
                          <div className="text-[11.5px] text-muted truncate">
                            {kindLabel} · {scopeLabel}
                            {!a.ready ? ' · Not signed in' : a.limitedUntil ? ` · At limit until ${time(a.limitedUntil)}` : ''}
                            {usageByAccount[a.id] ? (
                              <span className="tabular-nums">
                                {' '}
                                · {usageByAccount[a.id].runs} {usageByAccount[a.id].runs === 1 ? 'run' : 'runs'} ·{' '}
                                {usageByAccount[a.id].totalTokens >= 1000
                                  ? `${(usageByAccount[a.id].totalTokens / 1000).toFixed(1)}k`
                                  : usageByAccount[a.id].totalTokens}{' '}
                                tokens
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        {!a.ready && (
                          <button
                            type="button"
                            onClick={() => void openConnect(a.provider, a)}
                            className="h-7 px-2.5 rounded-[6px] btn-primary text-[11.5px] font-medium cursor-pointer"
                          >
                            Sign in
                          </button>
                        )}
                        <span className="hidden sm:inline-flex items-center gap-1.5 text-[11.5px] text-muted">
                          <span className="w-5 h-5 rounded-full bg-subtle border border-hairline flex items-center justify-center text-[10px] text-secondary">
                            {initials(who)}
                          </span>
                          <span className="max-w-[90px] truncate">{who}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditLabel(a.label);
                            setError(null);
                            setView({ screen: 'manage', accountId: a.id });
                          }}
                          aria-label={`Manage ${a.label}`}
                          className="w-7 h-7 rounded-[6px] hover-surface flex items-center justify-center text-muted hover:text-primary cursor-pointer"
                        >
                          <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
