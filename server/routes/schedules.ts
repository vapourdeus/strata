/* Owner-only CRUD and manual trigger routes for recurring project agent schedules. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentSchedule, Project } from '../../src/types/strata';
import { requireOwner } from '../access/routes';
import type { AppContext } from '../context';
import { computeNextRunAt, listSchedules, runSchedule, saveSchedules } from '../agents/scheduler';
import { uid } from '../util';

const runnerIdSchema = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const cadenceSchema = z.enum(['hourly', 'daily', 'weekly']);

const createScheduleSchema = z.object({
  title: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(1).max(8000),
  runnerId: runnerIdSchema.default('codex'),
  cadence: cadenceSchema.default('daily'),
  hourUtc: z.number().int().min(0).max(23).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  enabled: z.boolean().default(true),
});

const updateScheduleSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().trim().min(1).max(8000).optional(),
  runnerId: runnerIdSchema.optional(),
  cadence: cadenceSchema.optional(),
  hourUtc: z.number().int().min(0).max(23).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  enabled: z.boolean().optional(),
});

export function scheduleRoutes(ctx: AppContext) {
  const app = new Hono();

  app.get('/projects/:projectId/schedules', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can manage schedules' }, 403);
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const schedules = await listSchedules(ctx, project.id);
    return c.json({ schedules });
  });

  app.post('/projects/:projectId/schedules', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can manage schedules' }, 403);
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const body = createScheduleSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid schedule' }, 400);

    const schedule: AgentSchedule = {
      id: uid('sch'),
      projectId: project.id,
      title: body.data.title,
      prompt: body.data.prompt,
      runnerId: body.data.runnerId,
      cadence: body.data.cadence,
      ...(body.data.cadence !== 'hourly' ? { hourUtc: body.data.hourUtc ?? 9 } : {}),
      ...(body.data.cadence === 'weekly' ? { dayOfWeek: body.data.dayOfWeek ?? 1 } : {}),
      enabled: body.data.enabled,
      nextRunAt: computeNextRunAt(body.data),
    };
    const all = await listSchedules(ctx);
    await saveSchedules(ctx, [schedule, ...all]);
    return c.json({ schedule }, 201);
  });

  app.patch('/projects/:projectId/schedules/:id', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can manage schedules' }, 403);
    const projectId = c.req.param('projectId');
    const id = c.req.param('id');
    const body = updateScheduleSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid schedule update' }, 400);

    const all = await listSchedules(ctx);
    const idx = all.findIndex((s) => s.id === id && s.projectId === projectId);
    if (idx < 0) return c.json({ error: 'Schedule not found' }, 404);

    const cur = all[idx];
    const nextCadence = body.data.cadence ?? cur.cadence;
    const timingChanged =
      body.data.cadence !== undefined ||
      body.data.hourUtc !== undefined ||
      body.data.dayOfWeek !== undefined ||
      (body.data.enabled === true && !cur.enabled);

    const updated: AgentSchedule = {
      ...cur,
      ...(body.data.title !== undefined ? { title: body.data.title } : {}),
      ...(body.data.prompt !== undefined ? { prompt: body.data.prompt } : {}),
      ...(body.data.runnerId !== undefined ? { runnerId: body.data.runnerId } : {}),
      cadence: nextCadence,
      hourUtc: nextCadence === 'hourly' ? undefined : (body.data.hourUtc ?? cur.hourUtc ?? 9),
      dayOfWeek: nextCadence === 'weekly' ? (body.data.dayOfWeek ?? cur.dayOfWeek ?? 1) : undefined,
      ...(body.data.enabled !== undefined ? { enabled: body.data.enabled } : {}),
    };
    if (timingChanged) {
      updated.nextRunAt = computeNextRunAt(updated);
    }

    const nextAll = [...all];
    nextAll[idx] = updated;
    await saveSchedules(ctx, nextAll);
    return c.json({ schedule: updated });
  });

  app.delete('/projects/:projectId/schedules/:id', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can manage schedules' }, 403);
    const projectId = c.req.param('projectId');
    const id = c.req.param('id');
    const all = await listSchedules(ctx);
    const nextAll = all.filter((s) => !(s.id === id && s.projectId === projectId));
    if (nextAll.length === all.length) return c.json({ error: 'Schedule not found' }, 404);
    await saveSchedules(ctx, nextAll);
    return c.json({ ok: true });
  });

  app.post('/projects/:projectId/schedules/:id/run', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can run schedules' }, 403);
    const projectId = c.req.param('projectId');
    const id = c.req.param('id');
    const all = await listSchedules(ctx);
    const sched = all.find((s) => s.id === id && s.projectId === projectId);
    if (!sched) return c.json({ error: 'Schedule not found' }, 404);
    const res = await runSchedule(ctx, sched, new Date(), c.req.header('x-strata-client'));
    return c.json(res);
  });

  return app;
}
