import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { actingMember, type Actor } from '../server/access/acting';
import { parseDeviceLogin, setDeviceLoginSpawner } from '../server/auth/oauth';
import { Orchestrator } from '../server/runners/orchestrator';
import { makeApp } from './helpers';

type T = Awaited<ReturnType<typeof makeApp>>;
const LAN = '192.168.1.20:8790';

/** JSON request as a given person (cookie), from another computer on the network. */
async function req(t: T, method: string, url: string, cookie?: string, body?: unknown, host = LAN) {
  const headers: Record<string, string> = { host };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await t.app.request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, cookie: res.headers.get('set-cookie')?.split(';')[0] }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A Team mode workspace with an owner, plus a helper to invite and sign in teammates. */
async function team(opts: Parameters<typeof makeApp>[0] = {}) {
  const t = await makeApp({ sample: false, ...opts });
  const claim = await req(t, 'POST', '/api/access/claim', undefined, { name: 'Ana Owner', email: 'ana@example.com', password: 'correct horse' }, 'localhost:5173');
  const owner = { cookie: claim.cookie!, actor: { id: claim.data.user.memberId, isOwner: true } as Actor };
  expect((await req(t, 'POST', '/api/access/mode', owner.cookie, { mode: 'team' }, 'localhost:5173')).status).toBe(200);
  const join = async (name: string) => {
    const token = (await req(t, 'POST', '/api/access/invites', owner.cookie, {})).data.token;
    const email = `${name.toLowerCase()}@example.com`;
    const res = await req(t, 'POST', '/api/access/join', undefined, { token, name, email, password: 'a long password' });
    return { cookie: res.cookie!, actor: { id: res.data.user.memberId, isOwner: false } as Actor };
  };
  return { t, owner, join };
}

type Status = { providers: { key: string; accounts?: { id: string; keyHint?: string; shared: boolean; canRemove: boolean; method: string }[] }[] };
const accountsOf = (data: Status, key: string) => data.providers.find((p) => p.key === key)!.accounts ?? [];

describe('personal AI accounts', () => {
  it("uses a teammate's own account first, then shared ones, and never someone else's", async () => {
    const used: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)['x-api-key'];
      used.push(key);
      if (key === 'sk-ben-personal' && used.filter((k) => k === key).length > 1) return new Response('rate_limit_error', { status: 429 });
      return new Response(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: key } })}\n\n`);
    }) as unknown as typeof fetch;
    const { t, owner, join } = await team({ fetch: fake, config: { runnerMode: 'auto' } });
    expect((await req(t, 'POST', '/api/auth/claude/key', owner.cookie, { apiKey: 'sk-owner-shared' })).status).toBe(200);
    const ben = await join('Ben');
    const cy = await join('Cy');
    expect((await req(t, 'POST', '/api/auth/claude/key', ben.cookie, { apiKey: 'sk-ben-personal' })).status).toBe(200);

    const orch = new Orchestrator(t.ctx.auth, t.ctx.config, fake);
    const as = (a: Actor) => actingMember.run(a, () => orch.run({ runnerId: 'claude-opus', prompt: 'hi' }));
    expect((await as(ben.actor)).text).toBe('sk-ben-personal');
    expect((await as(cy.actor)).text).toBe('sk-owner-shared');
    // Ben's account hits its limit, so he falls back to the shared one.
    expect((await as(ben.actor)).text).toBe('sk-owner-shared');
    expect(used.filter((k) => k === 'sk-ben-personal')).toHaveLength(2);

    // Each person sees their own accounts plus shared ones, and can only remove their own.
    const forCy = accountsOf((await req(t, 'GET', '/api/auth/status', cy.cookie)).data, 'claude');
    expect(forCy.map((a) => a.keyHint)).toEqual(['ends ared']);
    expect(forCy[0]).toMatchObject({ shared: true, canRemove: false });
    expect((await req(t, 'DELETE', `/api/auth/accounts/${forCy[0].id}`, cy.cookie)).status).toBe(403);
    const bensOwn = accountsOf((await req(t, 'GET', '/api/auth/status', ben.cookie)).data, 'claude').find((a) => !a.shared)!;
    expect((await req(t, 'DELETE', `/api/auth/accounts/${bensOwn.id}`, cy.cookie)).status).toBe(403);
    expect(accountsOf((await req(t, 'GET', '/api/auth/status', owner.cookie)).data, 'claude').some((a) => a.id === bensOwn.id)).toBe(false);
    expect((await req(t, 'DELETE', `/api/auth/accounts/${bensOwn.id}`, ben.cookie)).status).toBe(200);
  });

  it('keeps sharing and the server sign-ins to the owner', async () => {
    const { t, owner, join } = await team({ detectCli: async () => ({ ok: true, version: '1' }), config: { runnerMode: 'auto' } });
    const ben = await join('Ben');
    expect((await req(t, 'POST', '/api/auth/claude/cli', ben.cookie)).status).toBe(403);
    expect((await req(t, 'POST', '/api/auth/codex/accounts', ben.cookie, { method: 'cli' })).status).toBe(403);
    expect((await req(t, 'POST', '/api/auth/gemini/accounts', ben.cookie, { method: 'api-key', apiKey: 'AIza-ben-key', shared: true })).status).toBe(403);
    expect((await req(t, 'POST', '/api/auth/gemini/accounts', owner.cookie, { method: 'api-key', apiKey: 'AIza-owner-own', shared: false })).status).toBe(200);
    expect(accountsOf((await req(t, 'GET', '/api/auth/status', ben.cookie)).data, 'gemini')).toEqual([]);
  });

  it('runs Claude subscription tokens through the CLI in their own folder', async () => {
    const { t, join } = await team({ detectCli: async () => ({ ok: true, version: '1' }), config: { runnerMode: 'auto' } });
    const ben = await join('Ben');
    expect((await req(t, 'POST', '/api/auth/claude/accounts', ben.cookie, { method: 'token', token: 'short' })).status).toBe(400);
    const res = await req(t, 'POST', '/api/auth/claude/accounts', ben.cookie, { method: 'token', token: 'sk-ant-oat01-example-subscription-token' });
    expect(accountsOf(res.data, 'claude')[0]).toMatchObject({ method: 'token', shared: false, keyHint: 'token ends oken' });
    const orch = new Orchestrator(t.ctx.auth, t.ctx.config);
    const [first, fallback] = await orch.candidates('claude-opus', ben.actor.id);
    expect(first.backend).toBe('claude-cli');
    expect(first.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-example-subscription-token');
    expect(first.env?.CLAUDE_CONFIG_DIR).toContain(path.join('ai-accounts', first.accountId!));
    // Nothing is shared yet, so the server's own CLI login is the fallback.
    expect(fallback).toEqual({ backend: 'claude-cli' });
    expect((await orch.candidates('claude-opus', 'someone-else')).map((c) => c.accountId)).toEqual([undefined]);
  });

  it('signs in to ChatGPT with a link and one-time code', async () => {
    expect(parseDeviceLogin('1. Open\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n2. Enter\n   \x1b[94mAB12-CD34\x1b[0m')).toEqual({
      url: 'https://auth.openai.com/codex/device',
      code: 'AB12-CD34',
    });
    let home = '';
    const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => proc.emit('exit', null) });
    setDeviceLoginSpawner((env) => {
      home = env.CODEX_HOME;
      setTimeout(() => proc.stdout.write('Open \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\nCode \x1b[94mWXYZ-9876\x1b[0m\n'), 5);
      return proc;
    });
    const { t, join } = await team({ detectCli: async () => ({ ok: true, version: '1' }), config: { runnerMode: 'auto' } });
    const ben = await join('Ben');
    const started = await req(t, 'POST', '/api/auth/codex/device', ben.cookie, {});
    expect(started.data).toMatchObject({ url: 'https://auth.openai.com/codex/device', code: 'WXYZ-9876' });
    expect(accountsOf(started.data, 'codex')[0]).toMatchObject({ shared: false, signedIn: false, device: { code: 'WXYZ-9876' } });
    expect(home).toContain('ai-accounts');
    // The CLI finishes once the person approves in their browser.
    fs.writeFileSync(path.join(home, 'auth.json'), '{}');
    proc.emit('exit', 0);
    const after = accountsOf((await req(t, 'GET', '/api/auth/status', ben.cookie)).data, 'codex')[0] as { signedIn?: boolean; device?: unknown };
    expect(after.signedIn).toBe(true);
    expect(after.device).toBeUndefined();
  });

  it('treats the person at this computer as the owner in Just me mode', async () => {
    const t = await makeApp({ sample: false, config: { runnerMode: 'auto' } });
    const res = await req(t, 'POST', '/api/auth/claude/key', undefined, { apiKey: 'sk-local-shared' }, 'localhost:5173');
    expect(accountsOf(res.data, 'claude')[0]).toMatchObject({ shared: true, canRemove: true });
  });
});
