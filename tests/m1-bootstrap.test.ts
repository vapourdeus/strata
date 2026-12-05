import { describe, expect, it } from 'vitest';
import { createClient } from '@libsql/client';
import { migrate } from '../server/db/client';
import { makeApp } from './helpers';

describe('database, seed and workspace sync', () => {
  it('seeds the sample workspace and serves a snapshot', async () => {
    const t = await makeApp();
    const { status, data } = await t.get('/api/workspace');
    expect(status).toBe(200);
    expect(data.projects.map((p: { id: string }) => p.id)).toEqual(['teenyverse', 'new-project']);
    expect(data.members).toHaveLength(3);
    expect(data.tasks.length).toBeGreaterThanOrEqual(5);
    expect(data.threads[0].messages.length).toBeGreaterThan(0);
    expect(data.contextDocs.some((d: { suggestions: unknown[] }) => d.suggestions.length > 0)).toBe(true);
    expect(data.runners.every((r: { backend: string }) => r.backend === 'local')).toBe(true);
    expect(data.onboardingComplete).toBe(false);
  });

  it('keeps seed order for boards that list newest first', async () => {
    const t = await makeApp();
    const { data } = await t.get('/api/workspace');
    const { INITIAL_TASKS } = await import('./fixtures/sample');
    expect(data.tasks.map((x: { id: string }) => x.id)).toEqual(INITIAL_TASKS.map((x) => x.id));
  });

  it('round-trips nested entities through the generic upsert and broadcasts changes', async () => {
    const t = await makeApp();
    const { data } = await t.get('/api/workspace');
    const node = data.nodes[0];
    const updated = { ...node, x: 999, comments: [...node.comments, { id: 'cm-t', authorId: 'nuha', authorName: 'Nuha', text: 'Looks right' }] };
    const res = await t.put(`/api/collections/nodes/${node.id}`, updated);
    expect(res.status).toBe(200);
    expect(t.ctx.hub.log.at(-1)).toMatchObject({ type: 'changes' });
    const again = await t.get('/api/workspace');
    const saved = again.data.nodes.find((n: { id: string }) => n.id === node.id);
    expect(saved.x).toBe(999);
    expect(saved.comments.at(-1).text).toBe('Looks right');
  });

  it('prepends new tasks and deletes entities', async () => {
    const t = await makeApp();
    const task = {
      id: 'T-NEW',
      projectId: 'teenyverse',
      title: 'Fresh task',
      milestone: 'Milestone 1: Core engine',
      status: 'Ready',
      assigneeId: 'anan',
      description: 'x',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    await t.put('/api/collections/tasks/T-NEW', task);
    let snap = await t.get('/api/workspace');
    expect(snap.data.tasks[0].id).toBe('T-NEW');
    await t.del('/api/collections/tasks/T-NEW');
    snap = await t.get('/api/workspace');
    expect(snap.data.tasks.some((x: { id: string }) => x.id === 'T-NEW')).toBe(false);
  });

  it('rejects unknown collections and mismatched ids', async () => {
    const t = await makeApp();
    expect((await t.put('/api/collections/nope/x', { id: 'x' })).status).toBe(404);
    expect((await t.put('/api/collections/tasks/a', { id: 'b' })).status).toBe(400);
  });

  it('migrations are idempotent and add new columns', async () => {
    const client = createClient({ url: ':memory:' });
    await client.execute('CREATE TABLE "members" ("id" text PRIMARY KEY, "name" text NOT NULL)');
    await migrate(client);
    await migrate(client);
    const cols = await client.execute('PRAGMA table_info("members")');
    expect(cols.rows.map((r) => r.name)).toEqual(expect.arrayContaining(['id', 'name', 'handle', 'role', 'initials']));
  });
});

describe('onboarding and provider auth', () => {
  const detect = async (cli: string) => ({ ok: cli === 'claude' || cli === 'codex', version: `${cli} 1.0` });

  it('reports CLI sessions and local-only OAuth providers', async () => {
    const t = await makeApp({ detectCli: detect, config: { runnerMode: 'auto' } });
    const { data } = await t.get('/api/auth/status');
    const by = Object.fromEntries(data.providers.map((p: { key: string }) => [p.key, p]));
    expect(by.github.oauthConfigured).toBe(false);
    expect(by.google.detail).toContain('GOOGLE_CLIENT_ID');
    expect(by.claude.connected).toBe(false);
  });

  it('connects a detected CLI session in one click and records onboarding', async () => {
    const t = await makeApp({ detectCli: detect, config: { runnerMode: 'auto' } });
    const res = await t.post('/api/auth/claude/cli');
    expect(res.status).toBe(200);
    const claude = res.data.providers.find((p: { key: string }) => p.key === 'claude');
    expect(claude).toMatchObject({ connected: true, method: 'cli' });
    expect((await t.post('/api/auth/gemini/cli')).status).toBe(404);
    await t.post('/api/auth/onboarding', { complete: true });
    expect((await t.get('/api/auth/status')).data.onboardingComplete).toBe(true);
    const runners = (await t.get('/api/runners')).data;
    expect(runners.find((r: { id: string }) => r.id === 'claude-opus').backend).toBe('claude-cli');
  });

  it('stores API keys as a fallback', async () => {
    const t = await makeApp({ config: { runnerMode: 'auto' } });
    expect((await t.post('/api/auth/gemini/key', { apiKey: 'x' })).status).toBe(400);
    const res = await t.post('/api/auth/gemini/key', { apiKey: 'AIza-test-key-123' });
    expect(res.data.providers.find((p: { key: string }) => p.key === 'gemini')).toMatchObject({ connected: true, method: 'api-key' });
    expect(await t.ctx.auth.apiKey('gemini')).toBe('AIza-test-key-123');
  });

  it('falls back gracefully when OAuth client IDs are missing', async () => {
    const t = await makeApp();
    const res = await t.get('/api/auth/google/start');
    expect(res.status).toBe(409);
    expect(res.data.mode).toBe('local');
  });

  it('runs the full OAuth code flow with PKCE and stores the token', async () => {
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 3600 }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const t = await makeApp({
      fetch: fakeFetch,
      config: { env: { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec' } },
    });
    const start = await t.app.request('/api/auth/google/start');
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get('location')!);
    expect(location.host).toBe('accounts.google.com');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('redirect_uri')).toBe('http://localhost:5173/api/auth/google/callback');
    const state = location.searchParams.get('state')!;

    const cb = await t.app.request(`/api/auth/google/callback?code=abc&state=${state}`);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toContain('connected=google');
    expect(calls[0].url).toBe('https://oauth2.googleapis.com/token');
    expect(calls[0].body).toContain('code_verifier=');
    expect(await t.ctx.auth.accessToken('google')).toBe('tok-1');

    const replay = await t.app.request(`/api/auth/google/callback?code=abc&state=${state}`);
    expect(replay.headers.get('location')).toContain('auth_error=');
  });
});
