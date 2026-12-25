/* Centralized, serialized task ID allocation shared by every task creation path. */
import type { AppContext } from './context';

interface TaskSeqState {
  queue: Promise<unknown>;
  maxReserved: number;
  inFlight: Set<string>;
}

const stateByStore = new WeakMap<object, TaskSeqState>();

function getState(ctx: AppContext): TaskSeqState {
  let st = stateByStore.get(ctx.store);
  if (!st) {
    st = { queue: Promise.resolve(), maxReserved: 100, inFlight: new Set() };
    stateByStore.set(ctx.store, st);
  }
  return st;
}

function parseTaskNum(id: string): number {
  const m = id.match(/^T-(\d+)$/);
  return m ? Number(m[1]) : 0;
}

/**
 * Reserve one or more strictly unique sequential task IDs (`T-101`, `T-102`, ...).
 * Call `release()` in a `finally` block after committing (or aborting) the task write.
 * The high-water sequence never moves backward so concurrent requests never reuse an ID.
 */
export async function reserveTaskIds(
  ctx: AppContext,
  count = 1
): Promise<{ ids: string[]; release: () => void }> {
  const st = getState(ctx);
  const run = st.queue.then(async () => {
    const dbMax = (await ctx.store.all('tasks')).reduce((max, t) => Math.max(max, parseTaskNum(t.id)), 100);
    const start = Math.max(dbMax, st.maxReserved) + 1;
    const n = Math.max(0, count);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `T-${start + i}`;
      ids.push(id);
      st.inFlight.add(id);
    }
    if (n > 0) st.maxReserved = start + n - 1;
    return {
      ids,
      release: () => {
        for (const id of ids) st.inFlight.delete(id);
      },
    };
  });
  st.queue = run.catch(() => undefined);
  return run;
}

/**
 * Serialized guard for direct `PUT /api/collections/tasks/:id` writes.
 * Rejects writes that collide with an in-flight server reservation (or existing ID when createOnly=true),
 * and advances the shared high-water counter when a brand-new task ID is written directly.
 */
export async function claimTaskIdForPut(
  ctx: AppContext,
  id: string,
  createOnly: boolean,
  projectId?: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  const st = getState(ctx);
  const run = st.queue.then(async () => {
    if (st.inFlight.has(id)) {
      return { ok: false as const, error: `Task ID ${id} is currently being allocated by another request.` };
    }
    const existing = (await ctx.store.get('tasks', id)) as { projectId?: string } | undefined;
    if (createOnly && existing) {
      return { ok: false as const, error: `Task ID ${id} already exists.` };
    }
    // A task never moves between projects, so a mismatch means two clients picked the same new ID.
    if (existing && projectId !== undefined && existing.projectId !== projectId) {
      return { ok: false as const, error: `Task ID ${id} already belongs to another project.` };
    }
    const num = parseTaskNum(id);
    if (num > st.maxReserved) st.maxReserved = num;
    return { ok: true as const };
  });
  st.queue = run.catch(() => undefined);
  return run;
}
