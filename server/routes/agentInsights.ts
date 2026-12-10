/*
 * Agent insights routes:
 * - POST /api/tasks/:taskId/ai-review  Run a second-model AI review on a task
 * - GET  /api/tasks/:taskId/runs       List per-run structured timeline events for a task
 * - GET  /api/usage                    Aggregated token, cost, and duration usage
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentModelId } from '../../src/types/strata';
import { runAiReview } from '../agents/review';
import { getTaskRuns } from '../agents/timeline';
import type { AppContext } from '../context';
import { actorId, allMembers } from '../inbox';
import { aggregateUsage, listUsage } from '../runners/pricing';

const reviewBody = z
  .object({
    reviewerRunnerId: z.enum(['claude-opus', 'codex', 'gemini', 'fable']).optional(),
  })
  .optional();

export function agentInsightsRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/tasks/:taskId/ai-review', async (c) => {
    const taskId = c.req.param('taskId');
    let reviewerRunnerId: AgentModelId | undefined;
    try {
      const raw = await c.req.json().catch(() => undefined);
      const parsed = reviewBody.safeParse(raw);
      if (parsed.success && parsed.data?.reviewerRunnerId) {
        reviewerRunnerId = parsed.data.reviewerRunnerId;
      }
    } catch {
      /* empty body is valid */
    }
    const memberId = await actorId(ctx, c).catch(() => undefined);
    const res = await runAiReview(ctx, taskId, {
      origin: c.req.header('x-strata-origin') ?? undefined,
      reviewerRunnerId,
      memberId,
    });
    if ('error' in res) return c.json({ error: res.error }, res.status as 400 | 404 | 500);
    return c.json(res);
  });

  app.get('/tasks/:taskId/runs', async (c) => {
    const taskId = c.req.param('taskId');
    const runs = await getTaskRuns(ctx.store, taskId);
    return c.json({ taskId, runs });
  });

  app.get('/usage', async (c) => {
    const projectId = c.req.query('projectId')?.trim() || undefined;
    const since = c.req.query('since')?.trim() || undefined;
    const records = await listUsage(ctx.store, { projectId, since });
    const summary = aggregateUsage(records);

    const [accounts, members] = await Promise.all([
      ctx.accounts.all().catch(() => []),
      allMembers(ctx).catch(() => []),
    ]);
    const accountLabels: Record<string, string> = { machine: 'This computer' };
    for (const a of accounts) accountLabels[a.id] = a.label;
    const memberNames: Record<string, string> = { workspace: 'Workspace' };
    for (const m of members) memberNames[m.id] = m.name;

    return c.json({ ...summary, accountLabels, memberNames });
  });

  return app;
}
