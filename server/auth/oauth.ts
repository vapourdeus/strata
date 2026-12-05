import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AiAccountView, ProviderKey, ProviderStatus } from '../../src/types/strata';
import type { Config } from '../config';
import { aiAccounts, providerCredentials } from '../db/schema';
import type { Store } from '../db/store';
import { run, uid } from '../util';

type FetchFn = typeof fetch;

interface OAuthProvider {
  key: 'github' | 'google' | 'microsoft';
  name: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  authorizeUrl: (env: Config['env']) => string;
  tokenUrl: (env: Config['env']) => string;
  scope: string;
  extraParams?: Record<string, string>;
  pkce: boolean;
}

export const OAUTH_PROVIDERS: Record<OAuthProvider['key'], OAuthProvider> = {
  github: {
    key: 'github',
    name: 'GitHub',
    clientIdEnv: 'GITHUB_CLIENT_ID',
    clientSecretEnv: 'GITHUB_CLIENT_SECRET',
    authorizeUrl: () => 'https://github.com/login/oauth/authorize',
    tokenUrl: () => 'https://github.com/login/oauth/access_token',
    scope: 'repo read:user',
    pkce: false,
  },
  google: {
    key: 'google',
    name: 'Google Drive',
    clientIdEnv: 'GOOGLE_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
    authorizeUrl: () => 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: () => 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive openid email',
    extraParams: { access_type: 'offline', prompt: 'consent' },
    pkce: true,
  },
  microsoft: {
    key: 'microsoft',
    name: 'SharePoint / OneDrive',
    clientIdEnv: 'MICROSOFT_CLIENT_ID',
    clientSecretEnv: 'MICROSOFT_CLIENT_SECRET',
    authorizeUrl: (env) => `https://login.microsoftonline.com/${env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/authorize`,
    tokenUrl: (env) => `https://login.microsoftonline.com/${env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/token`,
    scope: 'offline_access User.Read Files.ReadWrite.All Sites.ReadWrite.All',
    pkce: true,
  },
};

export type AiProvider = 'claude' | 'codex' | 'gemini';
export type AiAccount = typeof aiAccounts.$inferSelect;

/**
 * `dirEnv` points a CLI at its own sign-in folder, which is how one machine holds several
 * accounts. `dirSignedIn` is the file that CLI writes there after a successful login.
 * The Gemini CLI has no such setting, so extra Gemini accounts are API keys.
 */
export const AI_PROVIDERS: Record<AiProvider, { name: string; cli: string; keyEnv: string; credFile: string; dirEnv?: string; dirSignedIn?: string; loginArgs?: string }> = {
  claude: { name: 'Claude', cli: 'claude', keyEnv: 'ANTHROPIC_API_KEY', credFile: '.claude', dirEnv: 'CLAUDE_CONFIG_DIR', dirSignedIn: '.credentials.json' },
  codex: { name: 'ChatGPT / Codex', cli: 'codex', keyEnv: 'OPENAI_API_KEY', credFile: '.codex', dirEnv: 'CODEX_HOME', dirSignedIn: 'auth.json', loginArgs: 'login' },
  gemini: { name: 'Gemini', cli: 'gemini', keyEnv: 'GEMINI_API_KEY', credFile: '.gemini' },
};
export const isAiProvider = (k: string): k is AiProvider => k in AI_PROVIDERS;

export interface CredentialRow {
  provider: string;
  method: string;
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number | null;
  account: string | null;
}

/** Detects local CLI sessions, stores OAuth tokens and API keys, and answers "can we use X". */
export class AuthService {
  private cliCache = new Map<string, { ok: boolean; at: number; version: string }>();
  private pending = new Map<string, { provider: OAuthProvider['key']; verifier: string; at: number }>();

  constructor(
    private store: Store,
    private config: Config,
    private fetchFn: FetchFn = fetch,
    /** Overridable for tests. */
    readonly detectCli: (cli: string) => Promise<{ ok: boolean; version: string }> = defaultDetectCli,
    /** Google Drive for desktop and OneDrive folders found on this computer. */
    private syncRoots: () => { source: string; label: string; path: string }[] = () => []
  ) {}

  async cli(cli: string): Promise<{ ok: boolean; version: string }> {
    if (this.config.runnerMode === 'local') return { ok: false, version: '' };
    const hit = this.cliCache.get(cli);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    const res = await this.detectCli(cli);
    this.cliCache.set(cli, { ...res, at: Date.now() });
    return res;
  }

  private ghLoginCache: { login: string | null; at: number } | undefined;

  /** GitHub username of the signed-in gh CLI, or null when it cannot be read. */
  async ghLogin(): Promise<string | null> {
    if (this.config.runnerMode === 'local') return null;
    if (this.ghLoginCache && Date.now() - this.ghLoginCache.at < 5 * 60_000) return this.ghLoginCache.login;
    const res = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 });
    const login = res.code === 0 ? res.stdout.trim() || null : null;
    this.ghLoginCache = { login, at: Date.now() };
    return login;
  }

  async credential(provider: string): Promise<CredentialRow | undefined> {
    const [row] = await this.store.db.select().from(providerCredentials).where(eq(providerCredentials.provider, provider));
    return row;
  }

  async saveCredential(provider: string, data: Omit<CredentialRow, 'provider'>): Promise<void> {
    const row = { provider, ...data, updatedAt: new Date().toISOString() };
    await this.store.db
      .insert(providerCredentials)
      .values(row)
      .onConflictDoUpdate({ target: providerCredentials.provider, set: row });
  }

  async disconnect(provider: string): Promise<void> {
    await this.store.db.delete(providerCredentials).where(eq(providerCredentials.provider, provider));
  }

  oauthConfigured(key: OAuthProvider['key']): boolean {
    const p = OAUTH_PROVIDERS[key];
    return !!(this.config.env[p.clientIdEnv] && this.config.env[p.clientSecretEnv]);
  }

  /** API key for an AI provider: first stored key that is not at its limit, then environment. */
  async apiKey(provider: AiProvider): Promise<string | undefined> {
    const now = Date.now();
    const acct = (await this.aiAccounts(provider)).find((a) => a.method === 'api-key' && a.apiKey && !(a.limitedUntil && a.limitedUntil > now));
    return acct?.apiKey ?? (this.config.env[AI_PROVIDERS[provider].keyEnv] || undefined);
  }

  aiAccounts(provider: AiProvider): Promise<AiAccount[]> {
    return this.store.db.select().from(aiAccounts).where(eq(aiAccounts.provider, provider)).orderBy(aiAccounts.sortOrder);
  }

  /**
   * Add an account. The first CLI account uses the CLI's normal sign-in on this machine; each
   * further one gets its own folder under the data dir and signs in with the command we show.
   */
  async addAiAccount(provider: AiProvider, method: 'cli' | 'api-key', apiKey?: string): Promise<AiAccount> {
    const meta = AI_PROVIDERS[provider];
    const existing = await this.aiAccounts(provider);
    const id = uid('acct');
    let configDir: string | null = null;
    if (method === 'cli' && existing.some((a) => a.method === 'cli' && !a.configDir)) {
      if (!meta.dirEnv) throw Object.assign(new Error(`The ${meta.cli} CLI supports one account per machine. Add an API key for more.`), { status: 400 });
      configDir = path.resolve(this.config.dataDir, 'ai-accounts', id);
      fs.mkdirSync(configDir, { recursive: true });
    }
    const n = existing.filter((a) => a.method === method).length + 1;
    const label = method === 'api-key' ? `API key ${n}` : configDir ? `${meta.cli} account ${n}` : `${meta.cli} on this machine`;
    const sortOrder = Math.max(-1, ...existing.map((a) => a.sortOrder)) + 1;
    const row: AiAccount = { id, provider, label, method, configDir, apiKey: apiKey ?? null, limitedUntil: null, createdAt: new Date().toISOString(), sortOrder };
    await this.store.db.insert(aiAccounts).values(row);
    return row;
  }

  async removeAiAccount(id: string): Promise<void> {
    const [row] = await this.store.db.select().from(aiAccounts).where(eq(aiAccounts.id, id));
    if (!row) return;
    await this.store.db.delete(aiAccounts).where(eq(aiAccounts.id, id));
    if (row.configDir?.startsWith(path.resolve(this.config.dataDir) + path.sep)) fs.rmSync(row.configDir, { recursive: true, force: true });
  }

  /** Skip this account for an hour after it reports a usage or rate limit. */
  async markLimited(id: string, ms = 60 * 60_000): Promise<void> {
    await this.store.db.update(aiAccounts).set({ limitedUntil: Date.now() + ms }).where(eq(aiAccounts.id, id));
  }

  private accountView(a: AiAccount): AiAccountView {
    const meta = AI_PROVIDERS[a.provider as AiProvider];
    const view: AiAccountView = { id: a.id, label: a.label, method: a.method as AiAccountView['method'], signedIn: true };
    if (a.limitedUntil && a.limitedUntil > Date.now()) view.limitedUntil = a.limitedUntil;
    if (a.method === 'api-key') view.keyHint = `ends ${a.apiKey?.slice(-4) ?? ''}`;
    else if (a.configDir && meta.dirEnv) {
      // shortcut: macOS keeps Claude credentials in the Keychain, so the file check can miss a real sign-in there.
      view.signedIn = fs.existsSync(path.join(a.configDir, meta.dirSignedIn ?? ''));
      view.signInCommand = `${meta.dirEnv}="${a.configDir}" ${meta.cli}${meta.loginArgs ? ` ${meta.loginArgs}` : ''}`;
    } else view.signedIn = fs.existsSync(path.join(os.homedir(), meta.credFile));
    return view;
  }

  async status(): Promise<ProviderStatus[]> {
    const out: ProviderStatus[] = [];
    for (const key of ['claude', 'codex', 'gemini'] as const) {
      const meta = AI_PROVIDERS[key];
      const [accounts, cli] = await Promise.all([this.aiAccounts(key), this.cli(meta.cli)]);
      const signedIn = cli.ok && fs.existsSync(path.join(os.homedir(), meta.credFile));
      const envKey = !!this.config.env[meta.keyEnv];
      const method = (accounts[0]?.method as ProviderStatus['method']) ?? (envKey ? 'api-key' : 'none');
      out.push({
        key,
        name: meta.name,
        connected: accounts.length > 0 || envKey,
        method,
        cliDetected: signedIn,
        oauthConfigured: false,
        accounts: accounts.map((a) => this.accountView(a)),
        detail:
          accounts.length > 1
            ? `${accounts.length} accounts connected`
            : method === 'cli'
            ? `Using your signed-in ${meta.cli} CLI session${cli.version ? ` (${cli.version})` : ''}`
            : method === 'api-key'
              ? `Using an API key${envKey && !accounts.length ? ` from ${meta.keyEnv}` : ''}`
              : signedIn
                ? `Signed-in ${meta.cli} CLI found on this machine`
                : `No ${meta.cli} CLI session found. Add an API key instead.`,
      });
    }
    for (const key of ['github', 'google', 'microsoft'] as const) {
      const p = OAUTH_PROVIDERS[key];
      const cred = await this.credential(key);
      const configured = this.oauthConfigured(key);
      let cliDetected = false;
      let envToken = false;
      let account = cred?.account ?? null;
      if (key === 'github') {
        envToken = !!this.config.env.GITHUB_TOKEN;
        cliDetected = (await this.cli('gh')).ok;
        if (cred?.method === 'cli') account = await this.ghLogin();
      }
      const sync = key === 'google' ? this.syncRoots().find((r) => r.source === 'google-drive') : key === 'microsoft' ? this.syncRoots().find((r) => r.source !== 'google-drive') : undefined;
      out.push({
        key,
        name: p.name,
        syncFolder: sync?.path,
        connected: !!cred || envToken,
        method: (cred?.method as ProviderStatus['method']) ?? (envToken ? 'api-key' : 'none'),
        cliDetected,
        oauthConfigured: configured,
        detail: cred
          ? `Connected${account ? ` as ${account}` : ''}${cred.method === 'cli' ? ' through the gh CLI' : ''}`
          : envToken
            ? 'Using GITHUB_TOKEN from the environment'
            : sync
              ? `Found ${sync.label} on this computer. Pick a folder in Files to mirror, no sign-in needed.`
              : configured
              ? 'Ready for one-click OAuth'
              : key === 'github'
                ? `Local only. Add ${p.clientIdEnv} and ${p.clientSecretEnv} to .env to enable OAuth.`
                : `Install ${key === 'google' ? 'Google Drive for desktop' : 'OneDrive'} and Strata mirrors through it, no setup. Or add ${p.clientIdEnv} and ${p.clientSecretEnv} to .env.`,
      });
    }
    return out;
  }

  /** Access token for GitHub, Google or Microsoft, refreshing it when it has expired. */
  async accessToken(key: 'github' | 'google' | 'microsoft'): Promise<string | undefined> {
    const cred = await this.credential(key);
    if (!cred) {
      if (key === 'github' && this.config.env.GITHUB_TOKEN) return this.config.env.GITHUB_TOKEN;
      return undefined;
    }
    if (cred.method === 'cli' && key === 'github') {
      const res = await run('gh', ['auth', 'token'], { timeoutMs: 10_000 });
      return res.code === 0 ? res.stdout.trim() : undefined;
    }
    if (cred.expiresAt && cred.expiresAt < Date.now() + 60_000 && cred.refreshToken) {
      const p = OAUTH_PROVIDERS[key];
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: cred.refreshToken,
        client_id: this.config.env[p.clientIdEnv] ?? '',
        client_secret: this.config.env[p.clientSecretEnv] ?? '',
      });
      const res = await this.fetchFn(p.tokenUrl(this.config.env), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
      });
      if (res.ok) {
        const tok = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
        await this.saveCredential(key, {
          method: 'oauth',
          accessToken: tok.access_token,
          refreshToken: tok.refresh_token ?? cred.refreshToken,
          expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
          account: cred.account,
        });
        return tok.access_token;
      }
    }
    return cred.accessToken ?? undefined;
  }

  redirectUri(key: string): string {
    return `${this.config.publicUrl}/api/auth/${key}/callback`;
  }

  /** Build the provider authorize URL (with state and PKCE) for a one-click sign-in. */
  startUrl(key: OAuthProvider['key']): string {
    const p = OAUTH_PROVIDERS[key];
    const state = randomBytes(16).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    this.pending.set(state, { provider: key, verifier, at: Date.now() });
    const params = new URLSearchParams({
      client_id: this.config.env[p.clientIdEnv] ?? '',
      redirect_uri: this.redirectUri(key),
      response_type: 'code',
      scope: p.scope,
      state,
      ...(p.extraParams ?? {}),
    });
    if (p.pkce) {
      params.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
      params.set('code_challenge_method', 'S256');
    }
    return `${p.authorizeUrl(this.config.env)}?${params}`;
  }

  async finish(key: OAuthProvider['key'], code: string, state: string): Promise<void> {
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending || pending.provider !== key || Date.now() - pending.at > 10 * 60_000) {
      throw new Error('This sign-in link expired. Start the connection again.');
    }
    const p = OAUTH_PROVIDERS[key];
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(key),
      client_id: this.config.env[p.clientIdEnv] ?? '',
      client_secret: this.config.env[p.clientSecretEnv] ?? '',
    });
    if (p.pkce) body.set('code_verifier', pending.verifier);
    const res = await this.fetchFn(p.tokenUrl(this.config.env), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
    });
    const tok = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !tok.access_token) throw new Error(tok.error_description || tok.error || `Token exchange failed (${res.status})`);
    let account: string | null = null;
    try {
      if (key === 'github') {
        const u = await this.fetchFn('https://api.github.com/user', { headers: { authorization: `Bearer ${tok.access_token}`, 'user-agent': 'strata' } });
        account = ((await u.json()) as { login?: string }).login ?? null;
      }
    } catch {
      /* account label is optional */
    }
    await this.saveCredential(key, {
      method: 'oauth',
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? null,
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      account,
    });
  }
}

async function defaultDetectCli(cli: string): Promise<{ ok: boolean; version: string }> {
  const res = await run(cli, ['--version'], { timeoutMs: 15_000 });
  return { ok: res.code === 0, version: res.stdout.trim().split(/\r?\n/)[0]?.slice(0, 60) ?? '' };
}

const PROVIDER_KEYS: ProviderKey[] = ['claude', 'codex', 'gemini', 'github', 'google', 'microsoft'];
const isProvider = (k: string): k is ProviderKey => (PROVIDER_KEYS as string[]).includes(k);

export function authRoutes(auth: AuthService, store: Store, config: Config) {
  const app = new Hono();

  app.get('/status', async (c) =>
    c.json({ providers: await auth.status(), onboardingComplete: !!(await store.getSetting<boolean>('onboardingComplete')) })
  );

  app.post('/onboarding', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { complete?: boolean };
    await store.setSetting('onboardingComplete', body.complete !== false);
    return c.json({ ok: true });
  });

  /** One click: reuse a signed-in CLI session (claude, codex, gemini, gh). */
  app.post('/:provider/cli', async (c) => {
    const key = c.req.param('provider');
    if (!isProvider(key) || key === 'google' || key === 'microsoft') return c.json({ error: 'No CLI session for this provider' }, 400);
    const cliName = key === 'github' ? 'gh' : AI_PROVIDERS[key].cli;
    const cli = await auth.cli(cliName);
    if (!cli.ok) return c.json({ error: `The ${cliName} CLI was not found on this machine` }, 404);
    if (isAiProvider(key)) {
      const accounts = await auth.aiAccounts(key);
      if (!accounts.some((a) => a.method === 'cli' && !a.configDir)) await auth.addAiAccount(key, 'cli');
    } else await auth.saveCredential(key, { method: 'cli', accessToken: null, refreshToken: null, expiresAt: null, account: await auth.ghLogin() });
    return c.json({ providers: await auth.status() });
  });

  /** Another account for the same provider: a separate CLI sign-in folder, or another API key. */
  app.post('/:provider/accounts', async (c) => {
    const key = c.req.param('provider');
    if (!isAiProvider(key)) return c.json({ error: 'Only Claude, Codex and Gemini take extra accounts' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { method?: string; apiKey?: string };
    if (body.method === 'api-key') {
      if (!body.apiKey || body.apiKey.trim().length < 8) return c.json({ error: 'Enter a valid key' }, 400);
      await auth.addAiAccount(key, 'api-key', body.apiKey.trim());
    } else {
      if (!(await auth.cli(AI_PROVIDERS[key].cli)).ok) return c.json({ error: `Install the ${AI_PROVIDERS[key].cli} CLI first` }, 404);
      try {
        await auth.addAiAccount(key, 'cli');
      } catch (e) {
        return c.json({ error: (e as Error).message }, 400);
      }
    }
    return c.json({ providers: await auth.status() });
  });

  app.delete('/accounts/:id', async (c) => {
    await auth.removeAiAccount(c.req.param('id'));
    return c.json({ providers: await auth.status() });
  });

  app.post('/:provider/key', async (c) => {
    const key = c.req.param('provider');
    if (!isProvider(key)) return c.json({ error: 'Unknown provider' }, 400);
    const { apiKey } = (await c.req.json().catch(() => ({}))) as { apiKey?: string };
    if (!apiKey || apiKey.trim().length < 8) return c.json({ error: 'Enter a valid key' }, 400);
    if (isAiProvider(key)) await auth.addAiAccount(key, 'api-key', apiKey.trim());
    else await auth.saveCredential(key, { method: 'api-key', accessToken: apiKey.trim(), refreshToken: null, expiresAt: null, account: null });
    return c.json({ providers: await auth.status() });
  });

  app.post('/:provider/disconnect', async (c) => {
    const key = c.req.param('provider');
    if (isAiProvider(key)) for (const a of await auth.aiAccounts(key)) await auth.removeAiAccount(a.id);
    await auth.disconnect(key);
    return c.json({ providers: await auth.status() });
  });

  app.get('/:provider/start', (c) => {
    const key = c.req.param('provider');
    if (key !== 'github' && key !== 'google' && key !== 'microsoft') return c.json({ error: 'OAuth is not available for this provider' }, 400);
    if (!auth.oauthConfigured(key)) {
      const p = OAUTH_PROVIDERS[key];
      return c.json({ mode: 'local', error: `Add ${p.clientIdEnv} and ${p.clientSecretEnv} to .env to enable ${p.name} OAuth.` }, 409);
    }
    return c.redirect(auth.startUrl(key));
  });

  app.get('/:provider/callback', async (c) => {
    const key = c.req.param('provider');
    const code = c.req.query('code');
    const state = c.req.query('state') ?? '';
    const back = (q: string) => c.redirect(`${config.publicUrl}/?${q}`);
    if (key !== 'github' && key !== 'google' && key !== 'microsoft') return back('auth_error=unknown');
    if (!code) return back(`auth_error=${encodeURIComponent(c.req.query('error') ?? 'denied')}`);
    try {
      await auth.finish(key, code, state);
      return back(`connected=${key}`);
    } catch (e) {
      return back(`auth_error=${encodeURIComponent((e as Error).message)}`);
    }
  });

  return app;
}
