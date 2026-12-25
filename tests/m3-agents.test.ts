import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseClaudeLine, parseCodexLine, Orchestrator } from '../server/runners/orchestrator';
import { extractQuestion } from '../server/routes/threads';
import { ensureWorktree } from '../server/runners/worktrees';
import { makeApp } from './helpers';

const thread = async (t: Awaited<ReturnType<typeof makeApp>>, id: string) =>
  (await t.get('/api/workspace')).data.threads.find((x: { id: string }) => x.id === id);

function tempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-repo-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
}

describe('runner output parsing', () => {
  it('parses claude stream-json deltas and results', () => {
    expect(parseClaudeLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } }))).toEqual({ delta: 'Hi' });
    expect(parseClaudeLine(JSON.stringify({ type: 'result', result: 'Done' }))).toEqual({ final: 'Done' });
    expect(parseClaudeLine(JSON.stringify({ type: 'result', is_error: true, result: 'limit' }))).toEqual({ error: 'limit' });
    expect(parseClaudeLine('not json')).toEqual({});
  });

  it('parses codex exec --json events in both shapes', () => {
    expect(parseCodexLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Ok' } }))).toEqual({ final: 'Ok' });
    expect(parseCodexLine(JSON.stringify({ msg: { type: 'agent_message_delta', delta: 'a' } }))).toEqual({ delta: 'a' });
    expect(parseCodexLine(JSON.stringify({ type: 'turn.failed', error: { message: 'quota' } }))).toEqual({ error: 'quota' });
  });

  it('streams the Anthropic Messages API when only an API key is configured', async () => {
    const sse = [
      'event: content_block_delta',
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } })}`,
      `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'team' } })}`,
      '',
    ].join('\n');
    let sent: Record<string, unknown> = {};
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const t = await makeApp({ fetch: fakeFetch, config: { runnerMode: 'auto', env: { ANTHROPIC_API_KEY: 'sk-test' } } });
    const orch = new Orchestrator(t.ctx.auth, t.ctx.config, fakeFetch);
    const deltas: string[] = [];
    const res = await orch.run({ runnerId: 'claude-opus', prompt: 'hi', system: 'ctx', onDelta: (d) => deltas.push(d) });
    expect(res).toMatchObject({ text: 'Hello team', backend: 'anthropic-api' });
    expect(deltas).toEqual(['Hello ', 'team']);
    expect(sent).toMatchObject({ stream: true, system: 'ctx' });
  });

  it('falls back to the local runner when a provider call fails', async () => {
    const failing = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    const t = await makeApp({ fetch: failing, config: { runnerMode: 'auto', env: { GEMINI_API_KEY: 'g' } } });
    const orch = new Orchestrator(t.ctx.auth, t.ctx.config, failing);
    const res = await orch.run({ runnerId: 'gemini', prompt: 'hi', fallback: () => 'offline answer' });
    expect(res.backend).toBe('local');
    expect(res.text).toContain('offline answer');
  });

  it('extracts inline blocking questions from agent replies', () => {
    const reply = 'Ready.\n```strata-question\n{"prompt":"Which DB?","options":[{"label":"SQLite","summary":"Use SQLite"},{"label":"Postgres","summary":"Use Postgres"}]}\n```';
    const out = extractQuestion(reply);
    expect(out.text).toBe('Ready.');
    expect(out.question?.options.map((o) => o.label)).toEqual(['SQLite', 'Postgres']);
  });
});

describe('agent threads', () => {
  it('streams a chat reply into the thread', async () => {
    const t = await makeApp();
    const res = await t.post('/api/threads/th-1/messages', { text: 'Summarize the combat rules', author: { name: 'Anan', handle: '@anan' } });
    expect(res.status).toBe(200);
    await t.settle();
    const th = await thread(t, 'th-1');
    const last = th.messages.at(-1);
    expect(th.messages.at(-2)).toMatchObject({ role: 'human', text: 'Summarize the combat rules', senderName: 'Anan' });
    expect(last).toMatchObject({ role: 'agent', streaming: false, runnerId: 'codex' });
    expect(last.text).toContain('no AI could run');
  });

  it('dispatches a message as a task in an isolated scratch worktree', async () => {
    const t = await makeApp();
    const res = await t.post('/api/threads/th-onb/messages', { text: 'Build the faction map', dispatch: true, runnerId: 'claude-opus', author: { name: 'Jaime', memberId: 'jaime' } });
    expect(res.data.taskId).toMatch(/^T-\d+$/);
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const task = snap.tasks.find((x: { id: string }) => x.id === res.data.taskId);
    // In local runner mode, simulated runs must NOT falsely enter 'In review' or Inbox review queue (UX-02),
    // nor stay 'In progress' with no agent working: they go back to Ready.
    expect(task).toMatchObject({ status: 'Ready', runnerId: 'claude-opus', branch: `agent/${res.data.taskId.toLowerCase()}` });
    const wt = path.join(t.dir, 'worktrees', 'new-project', res.data.taskId.toLowerCase());
    expect(fs.existsSync(path.join(wt, '.git'))).toBe(true);
    const th = snap.threads.find((x: { id: string }) => x.id === 'th-onb');
    expect(th.linkedTaskId).toBe(res.data.taskId);
    expect(th.worktreePath).toBeUndefined();
    expect(th.messages.at(-1)?.simulated).toBe(true);
    expect(snap.inbox.filter((i: { taskId?: string; kind: string }) => i.taskId === res.data.taskId && i.kind === 'review')).toHaveLength(0);
  });

  it('creates real git worktrees from a linked repository', async () => {
    const repo = tempRepo();
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-wt-'));
    const wt = await ensureWorktree({ dataDir: data, projectId: 'p', taskId: 'T-7', repoPath: repo });
    expect(wt).toMatchObject({ branch: 'agent/t-7', source: 'git' });
    const branches = execFileSync('git', ['branch', '--list'], { cwd: repo }).toString();
    expect(branches).toContain('agent/t-7');
    const again = await ensureWorktree({ dataDir: data, projectId: 'p', taskId: 'T-7', repoPath: repo });
    expect(again.path).toBe(wt.path);
  });

  it('dispatches a board task once and links its thread', async () => {
    const t = await makeApp();
    const first = await t.post('/api/tasks/T-43/dispatch', { runnerId: 'gemini' });
    expect(first.data.threadId).toBe('th-3');
    const snapBefore = (await t.get('/api/workspace')).data;
    const fresh = snapBefore.tasks.find((x: { id: string; projectId: string }) => !snapBefore.threads.some((th: { linkedTaskId?: string }) => th.linkedTaskId === x.id));
    const res = await t.post(`/api/tasks/${fresh.id}/dispatch`, { runnerId: 'gemini' });
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const th = snap.threads.find((x: { id: string }) => x.id === res.data.threadId);
    expect(th).toMatchObject({ linkedTaskId: fresh.id, runnerId: 'gemini' });
    expect(th.messages[0].streaming).toBe(false);
  });

  it('resolves inline questions into a Context suggestion and unblocks the task', async () => {
    const t = await makeApp();
    const th = await thread(t, 'th-1');
    const msg = th.messages.find((m: { question?: unknown }) => m.question);
    const res = await t.post('/api/threads/th-1/answer', { messageId: msg.id, optionId: 'non-lethal', author: { name: 'Nuha', memberId: 'nuha' } });
    expect(res.status).toBe(200);
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const doc = snap.contextDocs.find((d: { id: string }) => d.id === 'CTX-02');
    expect(doc.suggestions[0]).toMatchObject({ status: 'pending', author: 'Nuha' });
    expect(doc.suggestions[0].afterText).toContain('1 HP');
    const task = snap.tasks.find((x: { id: string }) => x.id === 'T-42');
    expect(task.status).toBe('In progress');
    expect(task.blockedQuestion).toBeUndefined();
    const updated = snap.threads.find((x: { id: string }) => x.id === 'th-1');
    expect(updated.messages.find((m: { id: string }) => m.id === msg.id).question).toMatchObject({ resolvedOptionId: 'non-lethal', resolvedBy: 'Nuha' });
    expect((await t.post('/api/threads/th-1/answer', { messageId: msg.id, optionId: 'lethal' })).status).toBe(409);
  });

  it('hands a thread off to another runner with context preserved', async () => {
    const t = await makeApp();
    const res = await t.post('/api/threads/th-2/handoff', { runnerId: 'codex' });
    expect(res.status).toBe(200);
    await t.settle();
    const snap = (await t.get('/api/workspace')).data;
    const th = snap.threads.find((x: { id: string }) => x.id === 'th-2');
    expect(th.runnerId).toBe('codex');
    expect(th.messages.find((m: { quotaWarning?: unknown }) => m.quotaWarning).quotaWarning.handedOffTo).toBe('codex');
    expect(th.messages.at(-1)).toMatchObject({ runnerId: 'codex', senderName: 'GPT-6.2 Sol', streaming: false });
    const task = snap.tasks.find((x: { id: string }) => x.id === 'T-41');
    expect(task.runnerId).toBe('codex');
    expect(task.handoffNote.switchedTo).toBe('codex');
  });

  it('routes Floorplan Ask bar questions into the project thread', async () => {
    const t = await makeApp();
    const res = await t.post('/api/projects/teenyverse/ask', { question: 'Where are snapshots written?', focus: 'engine/db/snapshots.py', author: { name: 'Jaime' } });
    expect(res.status).toBe(200);
    await t.settle();
    const th = await thread(t, res.data.threadId);
    expect(th.messages.at(-2).text).toBe('About engine/db/snapshots.py: Where are snapshots written?');
    expect(th.messages.at(-1).streaming).toBe(false);
  });
});
