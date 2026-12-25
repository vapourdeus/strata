/* Recurring agent schedules: pure next-run calculation, tick runner, and unref'd minute timer. */
import type { AgentSchedule, Change, Project, ScheduleCadence, TaskItem } from '../../src/types/strata';
import { commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { ownerMemberId } from '../inbox';
import { reserveTaskIds } from '../taskIds';
import { pumpTaskQueue } from './queue';

export const SCHEDULES_SETTING_KEY = 'agentSchedules';

function clampInt(n: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Pure helper computing the next ISO timestamp strictly after `from` (default `new Date()`).
 * - `hourly`: next top of the hour UTC
 * - `daily`: next occurrence of `hourUtc` (default 9) at :00 UTC
 * - `weekly`: next occurrence of `dayOfWeek` (0=Sun..6=Sat, default 1=Mon) at `hourUtc` (default 9) :00 UTC
 */
export function computeNextRunAt(
  spec: { cadence: ScheduleCadence; hourUtc?: number; dayOfWeek?: number },
  from: Date = new Date()
): string {
  const nowMs = from.getTime();
  if (spec.cadence === 'hourly') {
    const d = new Date(nowMs);
    d.setUTCMinutes(0, 0, 0);
    d.setUTCHours(d.getUTCHours() + 1);
    return d.toISOString();
  }

  const hour = clampInt(spec.hourUtc, 9, 0, 23);

  if (spec.cadence === 'daily') {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0));
    if (d.getTime() <= nowMs) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return d.toISOString();
  }

  const day = clampInt(spec.dayOfWeek, 1, 0, 6);
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0));
  const diff = (day - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + diff);
  if (d.getTime() <= nowMs) {
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return d.toISOString();
}

export async function listSchedules(ctx: AppContext, projectId?: string): Promise<AgentSchedule[]> {
  const all = (await ctx.store.getSetting<AgentSchedule[]>(SCHEDULES_SETTING_KEY)) ?? [];
  return projectId ? all.filter((s) => s.projectId === projectId) : all;
}

export async function saveSchedules(ctx: AppContext, schedules: AgentSchedule[]): Promise<void> {
  await ctx.store.setSetting(SCHEDULES_SETTING_KEY, schedules);
}

/**
 * Trigger a single schedule immediately: create a Ready task with `autoRun: true`,
 * update `lastRunAt`/`nextRunAt`, and pump the project's task queue.
 */
export async function runSchedule(
  ctx: AppContext,
  schedule: AgentSchedule,
  now: Date = new Date(),
  origin?: string
): Promise<{ task: TaskItem; schedule: AgentSchedule; changes: Change[] }> {
  const project = (await ctx.store.get('projects', schedule.projectId)) as Project | undefined;
  const assigneeId = await ownerMemberId(ctx);
  const { ids, release } = await reserveTaskIds(ctx, 1);
  let task: TaskItem;
  let changes: Change[];
  try {
    task = {
      id: ids[0],
      projectId: schedule.projectId,
      title: schedule.title,
      milestone: project?.milestones[0] || 'Scheduled',
      status: 'Ready',
      assigneeId,
      runnerId: schedule.runnerId,
      description: schedule.prompt,
      checklist: [],
      comments: [],
      autoRun: true,
      startWeek: 1,
      durationWeeks: 1,
    };
    changes = await commit(ctx, [upsert('tasks', task)], origin);
  } finally {
    release();
  }

  const updated: AgentSchedule = {
    ...schedule,
    lastRunAt: now.toISOString(),
    nextRunAt: computeNextRunAt(schedule, now),
  };
  const all = await listSchedules(ctx);
  const idx = all.findIndex((s) => s.id === schedule.id);
  if (idx >= 0) {
    const nextAll = [...all];
    nextAll[idx] = updated;
    await saveSchedules(ctx, nextAll);
  }

  await pumpTaskQueue(ctx, schedule.projectId);
  return { task, schedule: updated, changes };
}

/**
 * Check all enabled schedules against `now` (default `new Date()`).
 * For each due schedule whose project exists, create a Ready autoRun task,
 * advance `lastRunAt`/`nextRunAt`, and pump the queue.
 */
export async function tickSchedules(
  ctx: AppContext,
  now: Date = new Date()
): Promise<{ triggered: { scheduleId: string; taskId: string }[] }> {
  const all = await listSchedules(ctx);
  if (!all.length) return { triggered: [] };
  const nowMs = now.getTime();
  const triggered: { scheduleId: string; taskId: string }[] = [];

  for (const sched of all) {
    if (!sched.enabled) continue;
    const dueMs = Date.parse(sched.nextRunAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;
    const project = await ctx.store.get('projects', sched.projectId);
    if (!project) continue;
    const { task } = await runSchedule(ctx, sched, now);
    triggered.push({ scheduleId: sched.id, taskId: task.id });
  }

  return { triggered };
}

/** Start an unref'd minute timer that ticks recurring schedules. */
export function startScheduleTimer(ctx: AppContext, intervalMs = 60_000): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    void tickSchedules(ctx).catch(() => undefined);
  }, intervalMs);
  timer.unref();
  return timer;
}
