import { describe, expect, it } from 'vitest';
import { makeApp } from './helpers';
import { Orchestrator } from '../server/runners/orchestrator';
import { SIGN_IN_RE } from '../server/runners/accounts';
import { handoffTarget, runnerState } from '../src/lib/models';

const ok = (text: string) =>
  new Response(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });

/** Anthropic stand-in: keys listed in `revoked` answer 401, the rest answer with their own name. */
function fakeAnthropic(revoked: Set<string>, seen: string[]) {
  return (async (_url: string, init: RequestInit) => {
    const key = String((init.headers as Record<string, string>)['x-api-key']);
    seen.push(key);
    if (revoked.has(key)) return new Response('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', { status: 401 });
    return ok(`answered by ${key}`);
  }) as unknown as typeof fetch;
}

async function setup(revoked: Set<string>) {
  const seen: string[] = [];
  const f = fakeAnthropic(revoked, seen);
  const t = await makeApp({ fetch: f, config: { runnerMode: 'auto', env: {} } });
  const orch = new Orchestrator(t.ctx.auth, t.ctx.config, f, async () => ({}), t.ctx.accounts);
  return { t, orch, seen };
}

describe('expired or revoked sign-ins', () => {
  it('recognises sign-in errors from each CLI and API, and not usage limits', () => {
    expect(SIGN_IN_RE.test('Failed to authenticate: OAuth session expired and could not be refreshed')).toBe(true);
    expect(SIGN_IN_RE.test('unexpected status 401 Unauthorized: Missing bearer or basic authentication in header')).toBe(true);
    expect(SIGN_IN_RE.test('{"error":{"type":"authentication_error","message":"invalid x-api-key"}}')).toBe(true);
    expect(SIGN_IN_RE.test('Not logged in. Please run /login')).toBe(true);
    expect(SIGN_IN_RE.test('rate limit, retry after 120')).toBe(false);
    expect(SIGN_IN_RE.test('npm ERR! missing script: test')).toBe(false);
  });

  it('moves past a revoked account, says Sign-in expired once every account fails, and clears on success', async () => {
    const revoked = new Set(['key-a']);
    const { t, orch, seen } = await setup(revoked);
    await t.post('/api/ai-accounts', { provider: 'claude', kind: 'api-key', secret: 'key-a' });
    await t.post('/api/ai-accounts', { provider: 'claude', kind: 'api-key', secret: 'key-b' });

    // A revoked account no longer stops the run: the next account answers.
    const res = await orch.run({ runnerId: 'claude-opus', prompt: 'hi' });
    expect(res.text).toBe('answered by key-b');
    expect(seen).toEqual(['key-a', 'key-b']);
    let status = (await orch.runners()).find((r) => r.id === 'claude-opus')!;
    expect(status.signInExpired).toBeUndefined();
    expect(runnerState(status)).toBe('Ready, 2 accounts');

    // When every sign-in fails, the answer says how to fix it and pickers stop saying Ready.
    revoked.add('key-b');
    const failed = await orch.run({ runnerId: 'claude-opus', prompt: 'again' });
    expect(failed.simulated).toBe(true);
    expect(failed.text).toContain('add an account in Settings, AI accounts');
    status = (await orch.runners()).find((r) => r.id === 'claude-opus')!;
    expect(status.signInExpired).toBe(true);
    expect(runnerState(status)).toBe('Sign-in expired');

    // The next successful run clears it.
    revoked.clear();
    await orch.run({ runnerId: 'claude-opus', prompt: 'fixed' });
    status = (await orch.runners()).find((r) => r.id === 'claude-opus')!;
    expect(status.signInExpired).toBeUndefined();
  });

  it('shows an expired CLI session in Setup instead of Connected', async () => {
    const t = await makeApp({ config: { runnerMode: 'auto', env: {} }, detectCli: async () => ({ ok: true, version: '1.0.0' }) });
    t.ctx.accounts.markSignInFailed(undefined, 'claude', 'Failed to authenticate: OAuth session expired');
    const { data } = await t.get('/api/auth/status');
    const claude = data.providers.find((p: { key: string }) => p.key === 'claude');
    if (claude.cliDetected) {
      expect(claude.signInExpired).toBe(true);
      expect(claude.detail).toContain('sign-in has expired');
    }
    const codex = data.providers.find((p: { key: string }) => p.key === 'codex');
    expect(codex.signInExpired).toBeUndefined();
  });
});

describe('usage limit handoff target', () => {
  const ready = { available: true };
  const later = new Date(Date.now() + 600_000).toISOString();

  it('hands Claude to Codex and Codex back to Claude', () => {
    const runners = { 'claude-opus': ready, codex: ready, gemini: { available: false } };
    expect(handoffTarget('claude-opus', runners)).toBe('codex');
    expect(handoffTarget('codex', runners)).toBe('claude-opus');
    expect(handoffTarget('fable', runners)).toBe('codex');
  });

  it('skips providers that are limited, signed out or not connected', () => {
    expect(handoffTarget('codex', { 'claude-opus': { available: true, limitedUntil: later }, codex: ready, gemini: ready })).toBe('gemini');
    expect(handoffTarget('codex', { 'claude-opus': { available: true, signInExpired: true }, codex: ready, gemini: { available: false } })).toBeUndefined();
  });
});
