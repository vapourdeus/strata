/* Task dependency graph helpers and auto-run queue with per-project concurrency cap. */
import type { TaskItem } from '../../src/types/strata';
import type { AppContext } from '../context';
import { isRunning } from '../inbox';
import { dispatchTask } from '../routes/threads';

export const DEFAULT_MAX_CONCURRENT_RUNS = 2;

/**
 * Pure cycle check: returns true if setting `taskId.blockedBy = nextBlockedBy`
 * would introduce a cycle in the task dependency graph (including self-dependency).
 */
export function hasDependencyCycle(
  tasks: Pick<TaskItem, 'id' | 'blockedBy'>[],
  taskId: string,
  nextBlockedBy: string[]
): boolean {
  if (!nextBlockedBy.length) return false;
  if (nextBlockedBy.includes(taskId)) return true;

  const deps = new Map<string, string[]>();
  for (const t of tasks) {
    deps.set(t.id, t.blockedBy ?? []);
  }
  deps.set(taskId, nextBlockedBy);

  const visited = new Set<string>();
  const stack = [...nextBlockedBy];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const next = deps.get(cur);
    if (!next) continue;
    for (const dep of next) {
      if (dep === taskId) return true;
      if (!visited.has(dep)) stack.push(dep);
    }
  }
  return false;
}

/** Return the blocker tasks referenced by `task.blockedBy` that are not yet `Done`. */
export function unresolvedBlockers<T extends Pick<TaskItem, 'id' | 'status'>>(
  task: Pick<TaskItem, 'blockedBy'>,
  tasks: T[]
): T[] {
  if (!task.blockedBy?.length) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blockers: T[] = [];
  for (const id of task.blockedBy) {
    const b = byId.get(id);
    if (b && b.status !== 'Done') blockers.push(b);
  }
  return blockers;
}

const pumpingProjects = new Set<string>();

/**
 * Dispatch eligible `Ready` tasks with `autoRun: true` whose `blockedBy` tasks are all `Done`,
 * respecting each project's `maxConcurrentRuns` (default 2).
 */
export async function pumpTaskQueue(ctx: AppContext, projectId?: string): Promise<{ dispatched: string[] }> {
  const allProjects = await ctx.store.all('projects');
  const targets = projectId ? allProjects.filter((p) => p.id === projectId) : allProjects;
  if (!targets.length) return { dispatched: [] };

  const allTasks = await ctx.store.all('tasks');
  const allThreads = await ctx.store.all('threads');
  const linkedTaskIds = new Set(allThreads.map((t) => t.linkedTaskId).filter((id): id is string => !!id));
  const dispatched: string[] = [];

  for (const project of targets) {
    if (pumpingProjects.has(project.id)) continue;
    pumpingProjects.add(project.id);
    try {
      const cap = Math.max(1, project.maxConcurrentRuns ?? DEFAULT_MAX_CONCURRENT_RUNS);
      const projectTasks = allTasks.filter((t) => t.projectId === project.id);
      let active = projectTasks.filter((t) => isRunning(t.id)).length;
      if (active >= cap) continue;

      const eligible = projectTasks.filter(
        (t) =>
          t.status === 'Ready' &&
          t.autoRun === true &&
          !isRunning(t.id) &&
          !linkedTaskIds.has(t.id) &&
          unresolvedBlockers(t, projectTasks).length === 0
      );

      for (const task of eligible) {
        if (active >= cap) break;
        const res = await dispatchTask(ctx, {
          taskId: task.id,
          runnerId: task.runnerId ?? 'codex',
          reasoning: task.reasoning,
          actorId: task.assigneeId,
        });
        if (res.ok && !res.alreadyDispatched) {
          dispatched.push(task.id);
          linkedTaskIds.add(task.id);
          active++;
        }
      }
    } finally {
      pumpingProjects.delete(project.id);
    }
  }

  return { dispatched };
}
