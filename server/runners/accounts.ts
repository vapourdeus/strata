/*
 * AI accounts: several per provider, shared with the team or owned by one person. A run tries the
 * acting person's own accounts first, then shared ones, then the machine's default sign-in, and
 * moves on when one hits its usage limit.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import type { Store } from '../db/store';
import { uid } from '../util';

export type Provider = 'claude' | 'codex' | 'gemini';
/** api-key: a provider API key. claude-token: from `claude setup-token`. codex-home: a Codex CLI sign-in kept in its own folder. */
export type AccountKind = 'api-key' | 'claude-token' | 'codex-home';

export interface AiAccount {
  id: string;
  provider: Provider;
  kind: AccountKind;
  label: string;
  /** API key or token. Never sent to browsers. */
  secret?: string;
  /** CODEX_HOME for codex-home accounts. */
  home?: string;
  /** Owner of a personal account. Unset means shared with the team. */
  memberId?: string;
  limitedUntil?: number;
  addedAt: number;
}

/** What browsers see. */
export interface AiAccountView {
  id: string;
  provider: Provider;
  kind: AccountKind;
  label: string;
  hint?: string;
  memberId?: string;
  limitedUntil?: number;
  ready: boolean;
}

const KEY = 'aiAccounts';

/** The person a request acts for, so runs started inside it prefer their own accounts. */
export const actingMember = new AsyncLocalStorage<string | undefined>();

export const providerOf = (runnerId: string): Provider => (runnerId === 'codex' ? 'codex' : runnerId === 'gemini' ? 'gemini' : 'claude');

export const QUOTA_RE = /usage limit|rate limit|rate_limit|quota|insufficient_quota|credit balance|429|overloaded|resource_exhausted/i;

/** A sign-in that no longer works: an expired CLI session, a revoked token or a bad API key. */
export const SIGN_IN_RE =
  /failed to authenticate|(oauth|session|token)[^.\n]{0,40}(expired|revoked)|not logged in|please (run [^.\n]*)?(\/login|log ?in|sign ?in)|invalid[ _-](x-)?api[ _-]?key|incorrect api key|authentication_error|\b401\b|unauthori[sz]ed/i;

/** What to do about an expired sign-in, in the words the person needs. */
export function signInHint(provider: Provider): string {
  if (provider === 'claude') return 'Run claude in a terminal and sign in with /login, or add an account in Settings, AI accounts.';
  if (provider === 'codex') return 'Run codex login in a terminal, or add an account in Settings, AI accounts.';
  return 'Run gemini in a terminal and sign in again, or add an API key in Settings, AI accounts.';
}

/** When a limit lifts, read from the provider's message where it says, else in an hour. */
export function limitEnds(message: string, now = Date.now()): number {
  const retry = message.match(/retry[- ]after[":\s]+(\d+)/i);
  if (retry) return now + Number(retry[1]) * 1000;
  const rel = message.match(/(?:in|after)\s+(\d+)\s*(second|minute|hour|day)s?/i);
  if (rel) {
    const unit = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[rel[2].toLowerCase() as 'second'];
    return now + Number(rel[1]) * unit;
  }
  return now + 3_600_000;
}

export class AccountPool {
  /** Limits on the machine's default sign-in per provider, which has no stored account. */
  private defaultLimit = new Map<Provider, number>();
  /** Sign-ins that failed on their last run, by account id or `default:<provider>`. Cleared by the next success. */
  private signInErrors = new Map<string, string>();

  constructor(
    private store: Store,
    private dataDir: string
  ) {}

  async all(): Promise<AiAccount[]> {
    return (await this.store.getSetting<AiAccount[]>(KEY)) ?? [];
  }

  private async write(list: AiAccount[]) {
    await this.store.setSetting(KEY, list);
  }

  view(a: AiAccount, now = Date.now()): AiAccountView {
    return {
      id: a.id,
      provider: a.provider,
      kind: a.kind,
      label: a.label,
      hint: a.secret ? `ends in ${a.secret.slice(-4)}` : undefined,
      memberId: a.memberId,
      ...(a.limitedUntil && a.limitedUntil > now ? { limitedUntil: a.limitedUntil } : {}),
      ready: ready(a),
    };
  }

  /** Accounts someone may see: every shared account and their own. */
  async visible(memberId: string | undefined, owner: boolean): Promise<AiAccountView[]> {
    return (await this.all()).filter((a) => !a.memberId || a.memberId === memberId || owner).map((a) => this.view(a));
  }

  async add(input: { provider: Provider; kind: AccountKind; label?: string; secret?: string; memberId?: string }): Promise<AiAccount> {
    const id = uid('acct');
    const account: AiAccount = {
      id,
      provider: input.provider,
      kind: input.kind,
      label: (input.label ?? '').trim().slice(0, 60) || defaultLabel(input.provider, input.kind),
      ...(input.secret ? { secret: input.secret.trim() } : {}),
      ...(input.kind === 'codex-home' ? { home: path.join(this.dataDir, 'codex-accounts', id) } : {}),
      ...(input.memberId ? { memberId: input.memberId } : {}),
      addedAt: Date.now(),
    };
    await this.write([...(await this.all()), account]);
    return account;
  }

  async get(id: string): Promise<AiAccount | undefined> {
    return (await this.all()).find((a) => a.id === id);
  }

  async update(id: string, patch: { label?: string; memberId?: string | null }): Promise<AiAccount | undefined> {
    const list = await this.all();
    let updated: AiAccount | undefined;
    const next = list.map((a) => {
      if (a.id !== id) return a;
      updated = {
        ...a,
        ...(patch.label?.trim() ? { label: patch.label.trim().slice(0, 60) } : {}),
        ...(patch.memberId === null ? { memberId: undefined } : patch.memberId !== undefined ? { memberId: patch.memberId } : {}),
      };
      return updated;
    });
    if (updated) await this.write(next);
    return updated;
  }

  async remove(id: string): Promise<boolean> {
    const list = await this.all();
    const next = list.filter((a) => a.id !== id);
    await this.write(next);
    return next.length !== list.length;
  }

  async setSecret(id: string, secret: string): Promise<void> {
    const clean = secret.trim();
    if (!clean) return;
    this.signInErrors.delete(id);
    await this.write((await this.all()).map((a) => (a.id === id ? { ...a, secret: clean, limitedUntil: undefined } : a)));
  }

  async markLimited(accountId: string | undefined, provider: Provider, until: number) {
    if (!accountId) {
      this.defaultLimit.set(provider, until);
      return;
    }
    await this.write((await this.all()).map((a) => (a.id === accountId ? { ...a, limitedUntil: until } : a)));
  }

  async clearLimit(accountId: string | undefined, provider: Provider) {
    if (!accountId) {
      this.defaultLimit.delete(provider);
      return;
    }
    const list = await this.all();
    if (list.some((a) => a.id === accountId && a.limitedUntil)) await this.write(list.map((a) => (a.id === accountId ? { ...a, limitedUntil: undefined } : a)));
  }

  markSignInFailed(accountId: string | undefined, provider: Provider, message: string) {
    this.signInErrors.set(accountId ?? `default:${provider}`, message.slice(0, 200));
  }

  clearSignInFailed(accountId: string | undefined, provider: Provider) {
    this.signInErrors.delete(accountId ?? `default:${provider}`);
  }

  /** The last sign-in error for an account, or for this machine's default sign-in when no id is given. */
  signInError(accountId: string | undefined, provider: Provider): string | undefined {
    return this.signInErrors.get(accountId ?? `default:${provider}`);
  }

  defaultLimitedUntil(provider: Provider, now = Date.now()): number | undefined {
    const until = this.defaultLimit.get(provider);
    return until && until > now ? until : undefined;
  }

  /** Accounts to try for a provider, in order: the person's own, then shared. Limited ones are skipped. */
  async usable(provider: Provider, memberId: string | undefined, now = Date.now()): Promise<AiAccount[]> {
    const list = (await this.all()).filter((a) => a.provider === provider && ready(a));
    const own = list.filter((a) => memberId && a.memberId === memberId);
    const shared = list.filter((a) => !a.memberId);
    return [...own, ...shared].filter((a) => !a.limitedUntil || a.limitedUntil <= now);
  }

  /** Every account that could serve the person, limited or not, for status. */
  async forStatus(provider: Provider, memberId: string | undefined): Promise<AiAccount[]> {
    return (await this.all()).filter((a) => a.provider === provider && (!a.memberId || a.memberId === memberId));
  }
}

/** A key or token is stored, or the Codex sign-in finished and left its auth file. */
export function ready(a: AiAccount): boolean {
  if (a.kind === 'codex-home') return !!a.home && fs.existsSync(path.join(a.home, 'auth.json'));
  return !!a.secret;
}

function defaultLabel(provider: Provider, kind: AccountKind): string {
  const name = provider === 'claude' ? 'Claude' : provider === 'codex' ? 'ChatGPT' : 'Gemini';
  return kind === 'api-key' ? `${name} API key` : `${name} subscription`;
}
