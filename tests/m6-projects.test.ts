import { describe, expect, it } from 'vitest';
import { Orchestrator } from '../server/runners/orchestrator';
import { makeApp } from './helpers';

describe('projects', () => {
  it('starts with no premade projects', async () => {
    const t = await makeApp({ sample: false });
    expect((await t.get('/api/workspace')).data.projects).toEqual([]);
  });

  it('creates a blank project with a canvas and a thread', async () => {
    const t = await makeApp({ sample: false });
    const res = await t.post('/api/projects', { name: 'Garden planner' });
    expect(res.data.project).toMatchObject({ name: 'Garden planner', isOnboarding: true });
    const snap = (await t.get('/api/workspace')).data;
    expect(snap.boards.filter((b: { projectId: string }) => b.projectId === res.data.project.id)).toHaveLength(1);
    expect((await t.post('/api/projects', {})).data.project.name).toBe('Untitled project');
  });
});

describe('several AI accounts', () => {
  it('adds API key accounts and fails over when one hits its usage limit', async () => {
    const seen: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)['x-api-key'];
      seen.push(key);
      if (key === 'sk-first-key') return new Response('{"error":{"type":"rate_limit_error"}}', { status: 429 });
      return new Response(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'from second' } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fake, config: { runnerMode: 'auto' } });
    await t.post('/api/auth/claude/key', { apiKey: 'sk-first-key' });
    const res = await t.post('/api/auth/claude/accounts', { method: 'api-key', apiKey: 'sk-second-key' });
    const claude = res.data.providers.find((p: { key: string }) => p.key === 'claude');
    expect(claude.accounts.map((a: { keyHint: string }) => a.keyHint)).toEqual(['ends -key', 'ends -key']);

    const orch = new Orchestrator(t.ctx.auth, t.ctx.config, fake);
    expect(await orch.run({ runnerId: 'claude-opus', prompt: 'hi' })).toMatchObject({ text: 'from second', backend: 'anthropic-api' });
    expect(seen).toEqual(['sk-first-key', 'sk-second-key']);
    // The limited account is skipped on the next run.
    await orch.run({ runnerId: 'claude-opus', prompt: 'again' });
    expect(seen.slice(2)).toEqual(['sk-second-key']);
    const runner = (await t.get('/api/runners')).data.find((r: { id: string }) => r.id === 'claude-opus');
    expect(runner).toMatchObject({ accounts: 1, limited: false });
  });

  it('gives each extra CLI account its own sign-in folder and command', async () => {
    const t = await makeApp({ detectCli: async () => ({ ok: true, version: '1.0' }), config: { runnerMode: 'auto' } });
    await t.post('/api/auth/codex/cli');
    const res = await t.post('/api/auth/codex/accounts', { method: 'cli' });
    const [first, second] = res.data.providers.find((p: { key: string }) => p.key === 'codex').accounts;
    expect(first.signInCommand).toBeUndefined();
    expect(second.signInCommand).toMatch(/^CODEX_HOME=".+ai-accounts.+" codex login$/);
    expect(second.signedIn).toBe(false);
    expect((await t.post('/api/auth/gemini/cli')).status).toBe(200);
    expect((await t.post('/api/auth/gemini/accounts', { method: 'cli' })).status).toBe(400);
    expect((await t.del(`/api/auth/accounts/${second.id}`)).data.providers.find((p: { key: string }) => p.key === 'codex').accounts).toHaveLength(1);
  });
});
