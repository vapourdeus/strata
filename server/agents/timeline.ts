/*
 * Structured per-run timeline for tasks. Stored in `ctx.store` settings keyed per task
 * (`taskRuns:<taskId>`), capped at the last 20 runs and 200 events per run.
 */
import type { AgentModelId } from '../../src/types/strata';
import type { Store } from '../db/store';
import { uid } from '../util';

export type RunEventKind = 'started' | 'tool' | 'checklist' | 'files' | 'question' | 'error' | 'finished';

export interface RunEvent {
  id: string;
  at: string;
  kind: RunEventKind;
  summary: string;
  detail?: string;
  files?: string[];
}

export interface TaskRunTimeline {
  id: string;
  taskId: string;
  runnerId?: AgentModelId;
  model?: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: 'running' | 'finished' | 'error';
  events: RunEvent[];
}

export interface RecordRunEventInput {
  kind: RunEventKind;
  summary: string;
  detail?: string;
  files?: string[];
  runId?: string;
  runnerId?: AgentModelId;
  model?: string;
  durationMs?: number;
  at?: string;
}

export const MAX_RUNS_PER_TASK = 20;
export const MAX_EVENTS_PER_RUN = 200;

const keyFor = (taskId: string) => `taskRuns:${taskId}`;
const queues = new Map<string, Promise<unknown>>();

/** Append a structured event to a task's run timeline. */
export async function recordRunEvent(store: Store, taskId: string, input: RecordRunEventInput): Promise<TaskRunTimeline> {
  const key = keyFor(taskId);
  let result!: TaskRunTimeline;

  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      const now = input.at ?? new Date().toISOString();
      const runs = (await store.getSetting<TaskRunTimeline[]>(key)) ?? [];
      const event: RunEvent = {
        id: uid('ev'),
        at: now,
        kind: input.kind,
        summary: input.summary.slice(0, 240),
        ...(input.detail ? { detail: input.detail.slice(0, 800) } : {}),
        ...(input.files?.length ? { files: input.files.slice(0, 50) } : {}),
      };

      let target: TaskRunTimeline | undefined;
      if (input.kind === 'started') {
        target = {
          id: input.runId ?? uid('run'),
          taskId,
          ...(input.runnerId ? { runnerId: input.runnerId } : {}),
          ...(input.model ? { model: input.model } : {}),
          startedAt: now,
          status: 'running',
          events: [event],
        };
        const updated = [...runs, target].slice(-MAX_RUNS_PER_TASK);
        await store.setSetting(key, updated);
        result = target;
        return;
      }

      const idx = input.runId ? runs.findIndex((r) => r.id === input.runId) : runs.length - 1;
      if (idx >= 0) {
        const cur = runs[idx];
        const nextEvents = [...cur.events, event].slice(-MAX_EVENTS_PER_RUN);
        const nextStatus: TaskRunTimeline['status'] =
          input.kind === 'error' ? 'error' : input.kind === 'finished' && cur.status !== 'error' ? 'finished' : cur.status;
        const finishedAt = input.kind === 'finished' || input.kind === 'error' ? now : cur.finishedAt;
        const durationMs =
          input.durationMs ??
          (cur.durationMs !== undefined
            ? cur.durationMs
            : finishedAt
              ? Math.max(0, Date.parse(finishedAt) - Date.parse(cur.startedAt))
              : undefined);
        target = {
          ...cur,
          ...(input.runnerId && !cur.runnerId ? { runnerId: input.runnerId } : {}),
          ...(input.model && !cur.model ? { model: input.model } : {}),
          status: nextStatus,
          ...(finishedAt ? { finishedAt } : {}),
          ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {}),
          events: nextEvents,
        };
        const updated = runs.map((r, i) => (i === idx ? target! : r)).slice(-MAX_RUNS_PER_TASK);
        await store.setSetting(key, updated);
        result = target;
        return;
      }

      // No run started yet for this task: create a synthetic run wrapper so standalone events are never lost.
      target = {
        id: input.runId ?? uid('run'),
        taskId,
        ...(input.runnerId ? { runnerId: input.runnerId } : {}),
        ...(input.model ? { model: input.model } : {}),
        startedAt: now,
        ...(input.kind === 'finished' || input.kind === 'error' ? { finishedAt: now } : {}),
        ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
        status: input.kind === 'error' ? 'error' : input.kind === 'finished' ? 'finished' : 'running',
        events: [event],
      };
      const updated = [...runs, target].slice(-MAX_RUNS_PER_TASK);
      await store.setSetting(key, updated);
      result = target;
    });

  queues.set(key, next);
  await next;
  return result;
}

/** Return recorded runs for a task, newest first. */
export async function getTaskRuns(store: Store, taskId: string): Promise<TaskRunTimeline[]> {
  const runs = (await store.getSetting<TaskRunTimeline[]>(keyFor(taskId))) ?? [];
  return [...runs].reverse();
}
