import { describe, expect, it } from 'vitest';
import type { TaskItem } from '../src/types/strata';
import { hasDependencyCycle, pumpTaskQueue } from '../server/agents/queue';
import { computeNextRunAt, listSchedules, saveSchedules, tickSchedules } from '../server/agents/scheduler';
import { commit } from '../server/context';
import { upsert } from '../server/db/store';
import { markRunning } from '../server/inbox';
import { makeApp } from './helpers';

describe('M20: task dependencies, auto-run queue, and scheduled agents', () => {
  it('detects direct, self, and transitive dependency cycles cleanly', () => {
    const tasks = [
      { id: 'T-1', blockedBy: [] as string[] },
      { id: 'T-2', blockedBy: ['T-1'] },
      { id: 'T-3', blockedBy: ['T-2'] },
      { id: 'T-4', blockedBy: ['T-1'] },
    ];

    expect(hasDependencyCycle(tasks, 'T-1', ['T-1'])).toBe(true);
    expect(hasDependencyCycle(tasks, 'T-1', ['T-2'])).toBe(true);
    expect(hasDependencyCycle(tasks, 'T-1', ['T-3'])).toBe(true);
    expect(hasDependencyCycle(tasks, 'T-4', ['T-2', 'T-3'])).toBe(false);
    expect(hasDependencyCycle(tasks, 'T-3', ['T-4'])).toBe(false);
  });

  it('rejects dependency cycles on task PUT (400) and blocked dispatch (409 unless force: true)', async () => {
    const app = await makeApp();
    const project = (await app.ctx.store.all('projects'))[0];

    const t1Res = await app.post('/api/tasks', {
      projectId: project.id,
      title: 'Foundation task',
      milestone: 'M1',
      status: 'Ready',
      assigneeId: 'maya',
    });
    const t2Res = await app.post('/api/tasks', {
      projectId: project.id,
      title: 'Dependent task',
      milestone: 'M1',
      status: 'Ready',
      assigneeId: 'maya',
    });
    expect(t1Res.status).toBe(200);
    expect(t2Res.status).toBe(200);
    const t1 = t1Res.data.task as TaskItem;
    const t2 = t2Res.data.task as TaskItem;

    // Set t2 blockedBy [t1.id] -> valid
    const setDep = await app.put(`/api/collections/tasks/${t2.id}`, { ...t2, blockedBy: [t1.id] });
    expect(setDep.status).toBe(200);

    // Setting t1 blockedBy [t2.id] creates a cycle -> 400
    const cycleRes = await app.put(`/api/collections/tasks/${t1.id}`, { ...t1, blockedBy: [t2.id] });
    expect(cycleRes.status).toBe(400);
    expect(cycleRes.data.error).toMatch(/cycle/i);

    // Dispatching blocked task t2 -> 409
    const blockedDispatch = await app.post(`/api/tasks/${t2.id}/dispatch`, { runnerId: 'codex' });
    expect(blockedDispatch.status).toBe(409);
    expect(blockedDispatch.data.error).toContain(t1.id);
    expect(blockedDispatch.data.blockers).toEqual([t1.id]);

    // Owner force-dispatching blocked task t2 -> 200
    const forcedDispatch = await app.post(`/api/tasks/${t2.id}/dispatch`, { runnerId: 'codex', force: true });
    expect(forcedDispatch.status).toBe(200);
    expect(forcedDispatch.data.threadId).toBeTruthy();

    await app.settle();
  });

  it('auto-run queue respects project maxConcurrentRuns and skips blocked tasks', async () => {
    const app = await makeApp();
    const project = (await app.ctx.store.all('projects'))[0];

    // Set concurrency cap to 2 via PATCH /api/projects/:projectId
    const patchRes = await app.app.request(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxConcurrentRuns: 2 }),
    });
    expect(patchRes.status).toBe(200);
    const updatedProj = await app.ctx.store.get('projects', project.id);
    expect(updatedProj?.maxConcurrentRuns).toBe(2);

    // Create a blocker task (not Done) + 3 Ready autoRun tasks + 1 blocked autoRun task
    const blocker: TaskItem = {
      id: 'T-900',
      projectId: project.id,
      title: 'Blocker task',
      milestone: 'M1',
      status: 'In progress',
      assigneeId: 'maya',
      description: 'Must finish first',
      checklist: [],
      comments: [],
      startWeek: 1,
      durationWeeks: 1,
    };
    const q1: TaskItem = {
      ...blocker,
      id: 'T-901',
      title: 'Queued task 1',
      status: 'Ready',
      autoRun: true,
    };
    const q2: TaskItem = {
      ...blocker,
      id: 'T-902',
      title: 'Queued task 2',
      status: 'Ready',
      autoRun: true,
    };
    const q3: TaskItem = {
      ...blocker,
      id: 'T-903',
      title: 'Queued task 3',
      status: 'Ready',
      autoRun: true,
    };
    const qBlocked: TaskItem = {
      ...blocker,
      id: 'T-904',
      title: 'Blocked queued task',
      status: 'Ready',
      autoRun: true,
      blockedBy: ['T-900'],
    };

    await commit(app.ctx, [
      upsert('tasks', blocker),
      upsert('tasks', q1),
      upsert('tasks', q2),
      upsert('tasks', q3),
      upsert('tasks', qBlocked),
    ]);

    // Simulate 1 task already actively running so only 1 slot remains (cap 2 - 1 active = 1)
    markRunning(blocker.id, true);
    try {
      const firstPass = await pumpTaskQueue(app.ctx, project.id);
      expect(firstPass.dispatched).toHaveLength(1);
      expect(firstPass.dispatched[0]).not.toBe(qBlocked.id);
    } finally {
      markRunning(blocker.id, false);
    }

    await app.settle();

    // After blocker finishes and becomes Done, qBlocked becomes eligible too
    const latestBlocker = (await app.ctx.store.get('tasks', blocker.id)) as TaskItem;
    await commit(app.ctx, [upsert('tasks', { ...latestBlocker, status: 'Done' })]);

    const secondPass = await pumpTaskQueue(app.ctx, project.id);
    // Cap is 2, so at most 2 dispatched in this single pass
    expect(secondPass.dispatched.length).toBeLessThanOrEqual(2);
    expect(secondPass.dispatched.length).toBeGreaterThanOrEqual(1);

    await app.settle();

    // All 4 autoRun tasks should eventually have linked threads
    const threads = await app.ctx.store.all('threads');
    const linked = new Set(threads.map((t) => t.linkedTaskId));
    expect(linked.has(q1.id)).toBe(true);
    expect(linked.has(q2.id)).toBe(true);
    expect(linked.has(q3.id)).toBe(true);
    expect(linked.has(qBlocked.id)).toBe(true);
  });

  it('computes nextRunAt accurately for hourly, daily, and weekly cadences', () => {
    const base = new Date('2026-06-10T08:30:00.000Z'); // Wednesday 08:30 UTC

    expect(computeNextRunAt({ cadence: 'hourly' }, base)).toBe('2026-06-10T09:00:00.000Z');
    // Exact top-of-hour advances by 1 full hour
    expect(computeNextRunAt({ cadence: 'hourly' }, new Date('2026-06-10T09:00:00.000Z'))).toBe('2026-06-10T10:00:00.000Z');

    // Daily: 09:00 UTC is still ahead on the same day
    expect(computeNextRunAt({ cadence: 'daily', hourUtc: 9 }, base)).toBe('2026-06-10T09:00:00.000Z');
    // Daily: 08:00 UTC already passed today -> tomorrow
    expect(computeNextRunAt({ cadence: 'daily', hourUtc: 8 }, base)).toBe('2026-06-11T08:00:00.000Z');

    // Weekly: Friday (5) at 10:00 UTC is 2 days ahead
    expect(computeNextRunAt({ cadence: 'weekly', dayOfWeek: 5, hourUtc: 10 }, base)).toBe('2026-06-12T10:00:00.000Z');
    // Weekly: Monday (1) at 09:00 UTC is next Monday (June 15)
    expect(computeNextRunAt({ cadence: 'weekly', dayOfWeek: 1, hourUtc: 9 }, base)).toBe('2026-06-15T09:00:00.000Z');
    // Weekly: same weekday (Wednesday = 3) earlier hour -> next Wednesday (June 17)
    expect(computeNextRunAt({ cadence: 'weekly', dayOfWeek: 3, hourUtc: 8 }, base)).toBe('2026-06-17T08:00:00.000Z');
  });

  it('manages schedules via CRUD routes and creates autoRun tasks on tickSchedules and Run now', async () => {
    const app = await makeApp();
    const project = (await app.ctx.store.all('projects'))[0];

    // Create schedule
    const createRes = await app.post(`/api/projects/${project.id}/schedules`, {
      title: 'Nightly dependency audit',
      prompt: 'Check outdated packages and summarize risks.',
      runnerId: 'codex',
      cadence: 'daily',
      hourUtc: 9,
    });
    expect(createRes.status).toBe(201);
    const sched = createRes.data.schedule;
    expect(sched.enabled).toBe(true);
    expect(sched.nextRunAt).toBeTruthy();

    // List schedules
    const listRes = await app.get(`/api/projects/${project.id}/schedules`);
    expect(listRes.status).toBe(200);
    expect(listRes.data.schedules.some((s: { id: string }) => s.id === sched.id)).toBe(true);

    // Move nextRunAt into the past and tickSchedules
    const all = await listSchedules(app.ctx);
    await saveSchedules(
      app.ctx,
      all.map((s) => (s.id === sched.id ? { ...s, nextRunAt: '2026-01-01T09:00:00.000Z' } : s))
    );

    const tickNow = new Date('2026-06-10T12:00:00.000Z');
    const tickRes = await tickSchedules(app.ctx, tickNow);
    expect(tickRes.triggered).toHaveLength(1);
    expect(tickRes.triggered[0].scheduleId).toBe(sched.id);

    const createdTask = await app.ctx.store.get('tasks', tickRes.triggered[0].taskId);
    expect(createdTask).toBeTruthy();
    expect(createdTask?.title).toBe('Nightly dependency audit');
    expect(createdTask?.autoRun).toBe(true);

    const updatedScheds = await listSchedules(app.ctx, project.id);
    const updatedSched = updatedScheds.find((s) => s.id === sched.id)!;
    expect(updatedSched.lastRunAt).toBe(tickNow.toISOString());
    expect(updatedSched.nextRunAt).toBe('2026-06-11T09:00:00.000Z');

    await app.settle();

    // Manual "Run now" endpoint
    const runNowRes = await app.post(`/api/projects/${project.id}/schedules/${sched.id}/run`, {});
    expect(runNowRes.status).toBe(200);
    expect(runNowRes.data.task.title).toBe('Nightly dependency audit');
    expect(runNowRes.data.task.autoRun).toBe(true);

    await app.settle();

    // Pause via PATCH, verify tickSchedules does not trigger when paused
    const patchRes = await app.app.request(`/api/projects/${project.id}/schedules/${sched.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).schedule.enabled).toBe(false);

    const tickPaused = await tickSchedules(app.ctx, new Date('2030-01-01T00:00:00.000Z'));
    expect(tickPaused.triggered).toHaveLength(0);

    // Delete schedule
    const delRes = await app.del(`/api/projects/${project.id}/schedules/${sched.id}`);
    expect(delRes.status).toBe(200);
    expect((await listSchedules(app.ctx, project.id)).find((s) => s.id === sched.id)).toBeUndefined();
  });
});
