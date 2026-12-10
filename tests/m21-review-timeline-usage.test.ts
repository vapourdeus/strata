import { describe, expect, it } from 'vitest';
import { executeStrataActions } from '../server/actions';
import { pickReviewRunner, runAiReview } from '../server/agents/review';
import { getTaskRuns, MAX_EVENTS_PER_RUN, MAX_RUNS_PER_TASK, recordRunEvent } from '../server/agents/timeline';
import { commit } from '../server/context';
import { upsert } from '../server/db/store';
import { finalizeTaskRun } from '../server/integrations/repoFlow';
import { aggregateUsage, estimateCostUsd, listUsage, priceForModel, recordUsage } from '../server/runners/pricing';
import type { AgentThread, Project, TaskItem } from '../src/types/strata';
import { makeApp } from './helpers';

describe('M21: AI review, run timeline, and usage/cost tracking', () => {
  it('picks a second-model reviewer from a different provider', () => {
    expect(pickReviewRunner('claude-opus')).toBe('codex');
    expect(pickReviewRunner('fable')).toBe('codex');
    expect(pickReviewRunner('codex')).toBe('claude-opus');
    expect(pickReviewRunner('gemini')).toBe('claude-opus');
    expect(pickReviewRunner(undefined)).toBe('codex');
  });

  it('runs deterministic offline AI review, saves aiReview on the task, and appends a task comment', async () => {
    const { ctx, post } = await makeApp();
    const tasks = await ctx.store.all('tasks');
    const task = tasks[0];
    expect(task).toBeDefined();

    // Ensure task has an author runner and one unchecked checklist item so offline review requests changes.
    const prepared: TaskItem = {
      ...task,
      runnerId: 'claude-opus',
      checklist: [
        { id: 'ck-1', text: 'Implement endpoint', done: true },
        { id: 'ck-2', text: 'Add edge case tests', done: false },
      ],
    };
    await commit(ctx, [upsert('tasks', prepared)]);
    const beforeComments = prepared.comments.length;

    const res = await post(`/api/tasks/${encodeURIComponent(prepared.id)}/ai-review`, {});
    expect(res.status).toBe(200);
    expect(res.data.review.reviewerRunnerId).toBe('codex');
    expect(res.data.review.verdict).toBe('changes');
    expect(res.data.review.findings.length).toBeGreaterThan(0);
    expect(res.data.review.simulated).toBe(true);

    const saved = (await ctx.store.get('tasks', prepared.id)) as TaskItem;
    expect(saved.aiReview?.verdict).toBe('changes');
    expect(saved.aiReview?.reviewerRunnerId).toBe('codex');
    expect(saved.comments.length).toBe(beforeComments + 1);
    expect(saved.comments[saved.comments.length - 1].body).toContain('AI review');

    // Completing all checklist items should produce an 'approve' verdict offline.
    await commit(ctx, [
      upsert('tasks', {
        ...saved,
        checklist: saved.checklist.map((c) => ({ ...c, done: true })),
      }),
    ]);
    const res2 = await runAiReview(ctx, prepared.id);
    expect('error' in res2).toBe(false);
    if (!('error' in res2)) {
      expect(res2.review.verdict).toBe('approve');
      expect(res2.task.aiReview?.verdict).toBe('approve');
    }
  });

  it('triggers AI review automatically in finalizeTaskRun when entering In review unless disabled', async () => {
    const { ctx, settle } = await makeApp();
    const project = (await ctx.store.all('projects'))[0] as Project;
    const task = (await ctx.store.all('tasks')).find((t) => t.projectId === project.id)!;

    const inProgress: TaskItem = {
      ...task,
      status: 'In progress',
      runnerId: 'codex',
      checklist: [{ id: 'ck-done', text: 'Ready to ship', done: true }],
      aiReview: undefined,
    };
    const thread: AgentThread = {
      id: 'th-finalize-test',
      projectId: project.id,
      title: inProgress.title,
      runnerId: 'codex',
      linkedTaskId: inProgress.id,
      status: 'active',
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    await commit(ctx, [upsert('projects', { ...project, aiReviewEnabled: true }), upsert('tasks', inProgress), upsert('threads', thread)]);

    await finalizeTaskRun(ctx, { task: inProgress, thread, summary: 'Implemented feature.' });
    await settle();

    const after = (await ctx.store.get('tasks', inProgress.id)) as TaskItem;
    expect(after.status).toBe('In review');
    expect(after.aiReview?.reviewerRunnerId).toBe('claude-opus');
    expect(after.aiReview?.verdict).toBe('approve');

    // Also verify finalizeTaskRun recorded a finished event in the task's run timeline.
    const runs = await getTaskRuns(ctx.store, inProgress.id);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.some((r) => r.events.some((e) => e.kind === 'finished'))).toBe(true);

    // Disable aiReviewEnabled on project and confirm no automatic review runs.
    await commit(ctx, [
      upsert('projects', { ...project, aiReviewEnabled: false }),
      upsert('tasks', { ...inProgress, id: 'T-NO-REVIEW', status: 'In progress', aiReview: undefined }),
    ]);
    const noRevTask = (await ctx.store.get('tasks', 'T-NO-REVIEW')) as TaskItem;
    await finalizeTaskRun(ctx, { task: noRevTask, thread: { ...thread, linkedTaskId: noRevTask.id }, summary: 'Done.' });
    await settle();
    const afterDisabled = (await ctx.store.get('tasks', 'T-NO-REVIEW')) as TaskItem;
    expect(afterDisabled.status).toBe('In review');
    expect(afterDisabled.aiReview).toBeUndefined();
  });

  it('records structured run timeline events, hooks update_task checkItems, caps storage, and serves GET /api/tasks/:taskId/runs', async () => {
    const { ctx, get } = await makeApp();
    const task = (await ctx.store.all('tasks'))[0];

    await recordRunEvent(ctx.store, task.id, {
      kind: 'started',
      runId: 'run-1',
      runnerId: 'claude-opus',
      model: 'claude-opus-5-5',
      summary: 'Started task run',
    });
    await recordRunEvent(ctx.store, task.id, {
      kind: 'files',
      runId: 'run-1',
      summary: 'Changed 2 files',
      files: ['src/app.ts', 'server/index.ts'],
    });
    await recordRunEvent(ctx.store, task.id, {
      kind: 'finished',
      runId: 'run-1',
      durationMs: 1450,
      summary: 'Completed run',
    });

    // Hook via update_task checkItems action.
    const checkTask: TaskItem = {
      ...task,
      checklist: [{ id: 'ck-hook', text: 'Wire timeline hook', done: false }],
    };
    await commit(ctx, [upsert('tasks', checkTask)]);
    await executeStrataActions(
      ctx,
      [{ action: 'update_task', taskId: checkTask.id, checkItems: ['ck-hook'] }],
      { projectId: checkTask.projectId, modelId: 'codex', actorName: 'Codex' }
    );

    const res = await get(`/api/tasks/${encodeURIComponent(task.id)}/runs`);
    expect(res.status).toBe(200);
    expect(res.data.taskId).toBe(task.id);
    expect(res.data.runs.length).toBe(1);
    const run = res.data.runs[0];
    expect(run.status).toBe('finished');
    expect(run.durationMs).toBe(1450);
    expect(run.events.map((e: { kind: string }) => e.kind)).toEqual(['started', 'files', 'finished', 'checklist']);
    expect(run.events[1].files).toEqual(['src/app.ts', 'server/index.ts']);

    // Verify run cap (last 20 runs) and event cap (last 200 events).
    for (let i = 0; i < MAX_RUNS_PER_TASK + 5; i++) {
      await recordRunEvent(ctx.store, 'T-CAP', { kind: 'started', runId: `r-${i}`, summary: `Run ${i}` });
    }
    const cappedRuns = await getTaskRuns(ctx.store, 'T-CAP');
    expect(cappedRuns.length).toBe(MAX_RUNS_PER_TASK);
    expect(cappedRuns[0].id).toBe(`r-${MAX_RUNS_PER_TASK + 4}`);

    for (let i = 0; i < MAX_EVENTS_PER_RUN + 15; i++) {
      await recordRunEvent(ctx.store, 'T-CAP', { kind: 'tool', runId: `r-${MAX_RUNS_PER_TASK + 4}`, summary: `Step ${i}` });
    }
    const afterEvents = await getTaskRuns(ctx.store, 'T-CAP');
    expect(afterEvents[0].events.length).toBe(MAX_EVENTS_PER_RUN);
  });

  it('calculates pricing estimates accurately across exact, prefix, and fallback models', () => {
    expect(priceForModel('claude-opus-5-5').estimated).toBe(true);
    expect(estimateCostUsd('claude-opus-5-5', 1_000_000, 1_000_000)).toBe(90);
    expect(estimateCostUsd('claude-sonnet-4-6-20260101', 500_000, 100_000)).toBe(3);
    expect(estimateCostUsd('gemini-2.5-flash', 1_000_000, 1_000_000)).toBe(0.75);
    expect(estimateCostUsd('gpt-6.2-sol', 200_000, 50_000)).toBe(2);
    expect(estimateCostUsd('unknown-model', 0, 0)).toBe(0);
  });

  it('captures usage on Orchestrator.run and aggregates by model, account, member, and day via GET /api/usage', async () => {
    const { ctx, get } = await makeApp();
    const project = (await ctx.store.all('projects'))[0] as Project;
    const task = (await ctx.store.all('tasks'))[0] as TaskItem;

    // Trigger a local run through Orchestrator (records estimated tokens + timeline events).
    const runRes = await ctx.runners.run({
      runnerId: 'claude-opus',
      mode: 'chat',
      prompt: 'Summarize the architecture of this workspace in two sentences.',
      projectId: project.id,
      taskId: task.id,
      memberId: 'm-alex',
    });
    expect(runRes.usage).toBeDefined();
    expect(runRes.usage?.estimated).toBe(true);
    expect(runRes.usage!.inputTokens).toBeGreaterThan(0);
    expect(runRes.usage!.outputTokens).toBeGreaterThan(0);

    // Record additional structured usage entries across models/accounts/days for aggregation checks.
    await recordUsage(ctx.store, {
      at: '2026-04-10T10:00:00.000Z',
      projectId: project.id,
      runnerId: 'codex',
      model: 'gpt-6.2-sol',
      backend: 'openai-api',
      accountId: 'acct-1',
      memberId: 'm-alex',
      inputTokens: 100_000,
      outputTokens: 50_000,
      estimated: false,
      durationMs: 2500,
      ok: true,
    });
    await recordUsage(ctx.store, {
      at: '2026-04-11T12:00:00.000Z',
      projectId: 'other-project',
      runnerId: 'gemini',
      model: 'gemini-2.5-flash',
      backend: 'gemini-api',
      accountId: 'acct-2',
      memberId: 'm-sam',
      inputTokens: 200_000,
      outputTokens: 100_000,
      estimated: false,
      durationMs: 1200,
      ok: true,
    });

    const all = await listUsage(ctx.store);
    const agg = aggregateUsage(all);
    expect(agg.totals.runs).toBe(3);
    expect(agg.byModel.length).toBe(3);
    expect(agg.byAccount.some((b) => b.key === 'acct-1')).toBe(true);
    expect(agg.byMember.some((b) => b.key === 'm-alex')).toBe(true);

    // Filtered endpoint check: projectId + since
    const res = await get(`/api/usage?projectId=${encodeURIComponent(project.id)}&since=2026-04-01T00:00:00.000Z`);
    expect(res.status).toBe(200);
    expect(res.data.totals.runs).toBe(2);
    expect(res.data.byModel.some((b: { key: string }) => b.key === 'gpt-6.2-sol')).toBe(true);
    expect(res.data.byAccount.some((b: { key: string }) => b.key === 'acct-1')).toBe(true);
    expect(res.data.byDay.length).toBeGreaterThanOrEqual(1);
    expect(res.data.pricingNote).toContain('estimates');
  });
});
