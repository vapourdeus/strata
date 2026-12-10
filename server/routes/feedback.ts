import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { ContextDoc, FeedbackItem, Project, TaskItem } from '../../src/types/strata';
import { commit, type AppContext } from '../context';
import { actorId, ownerMemberId } from '../inbox';
import { reserveTaskIds } from '../taskIds';
import { apiKeys } from '../db/schema';
import { upsert } from '../db/store';
import { isoDate } from '../util';

async function nextId(ctx: AppContext, collection: 'feedback' | 'tasks', prefix: string, floor: number): Promise<string> {
  const n = (await ctx.store.all(collection)).reduce((m, x) => Math.max(m, Number(x.id.match(new RegExp(`^${prefix}-(\\d+)$`))?.[1] ?? 0)), floor);
  return `${prefix}-${n + 1}`;
}

export function feedbackApi(ctx: AppContext) {
  const app = new Hono();

  /** Public ingest: POST /v2/reporting-api/feedback with Authorization: Bearer <reporting key>. */
  app.post('/reporting-api/feedback', async (c) => {
    const key = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
    if (!key) return c.json({ error: 'Missing reporting key' }, 401);
    const [row] = await ctx.store.db.select().from(apiKeys).where(eq(apiKeys.key, key));
    if (!row) return c.json({ error: 'Invalid reporting key' }, 401);
    const body = z.object({ content: z.string().min(1).max(10_000), reporter: z.string().max(120).default('API'), quote: z.string().max(500).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'content is required' }, 400);
    const item: FeedbackItem = { id: await nextId(ctx, 'feedback', 'FB', 100), projectId: row.projectId, reporter: body.data.reporter, createdAt: new Date().toISOString(), status: 'To process', content: body.data.content, quote: body.data.quote };
    await commit(ctx, [upsert('feedback', item)]);
    return c.json({ id: item.id }, 201);
  });

  return app;
}

export function feedbackRoutes(ctx: AppContext) {
  const app = new Hono();

  app.get('/projects/:projectId/reporting-key', async (c) => {
    const projectId = c.req.param('projectId');
    let [row] = await ctx.store.db.select().from(apiKeys).where(eq(apiKeys.projectId, projectId));
    if (!row) {
      if (!(await ctx.store.get('projects', projectId))) return c.json({ error: 'Project not found' }, 404);
      row = { id: `key-${projectId}`, projectId, label: 'Default reporting key', key: `strata_${randomBytes(18).toString('hex')}`, createdAt: new Date().toISOString() };
      await ctx.store.db.insert(apiKeys).values(row).onConflictDoNothing();
      const [saved] = await ctx.store.db.select().from(apiKeys).where(eq(apiKeys.projectId, projectId));
      if (saved) row = saved;
    }
    return c.json({ key: row.key, endpoint: '/v2/reporting-api/feedback' });
  });

  app.post('/feedback', async (c) => {
    const body = z.object({ projectId: z.string(), reporter: z.string().min(1).max(120), content: z.string().min(1).max(10_000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid feedback' }, 400);
    const item: FeedbackItem = { id: await nextId(ctx, 'feedback', 'FB', 100), projectId: body.data.projectId, reporter: body.data.reporter, createdAt: new Date().toISOString(), status: 'To process', content: body.data.content };
    return c.json({ item, changes: await commit(ctx, [upsert('feedback', item)], c.req.header('x-strata-client')) });
  });

  /** One-click Create task from a feedback report. */
  app.post('/feedback/:id/create-task', async (c) => {
    const item = (await ctx.store.get('feedback', c.req.param('id'))) as FeedbackItem | undefined;
    if (!item) return c.json({ error: 'Feedback not found' }, 404);
    const { assigneeId } = (await c.req.json().catch(() => ({}))) as { assigneeId?: string };
    const project = (await ctx.store.get('projects', item.projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const defaultAssignee = assigneeId ?? (await actorId(ctx, c)) ?? (await ownerMemberId(ctx)) ?? '';
    const { ids, release } = await reserveTaskIds(ctx, 1);
    try {
      const task: TaskItem = {
        id: ids[0],
        projectId: item.projectId,
        title: (item.quote || item.content).slice(0, 80),
        milestone: project.milestones[1] ?? project.milestones[0] ?? '',
        status: 'Ready',
        assigneeId: defaultAssignee as TaskItem['assigneeId'],
        dueDate: isoDate(10),
        description: item.content,
        checklist: [{ id: `ck-${item.id}`, text: `Resolve report ${item.id}`, done: false }],
        comments: [],
        startWeek: 4,
        durationWeeks: 2,
      };
      const changes = await commit(ctx, [upsert('tasks', task), upsert('feedback', { ...item, status: 'Processed', linkedTaskId: task.id })], c.req.header('x-strata-client'));
      return c.json({ taskId: task.id, changes });
    } finally {
      release();
    }
  });

  /** Markdown export of a Context doc, including pending tracked suggestions. */
  app.get('/context/:docId/export', async (c) => {
    const doc = (await ctx.store.get('contextDocs', c.req.param('docId'))) as ContextDoc | undefined;
    if (!doc) return c.notFound();
    const md = [
      `# ${doc.title}`,
      '',
      `${doc.section} · ${doc.id} · updated by ${doc.updatedBy}`,
      '',
      doc.summary,
      '',
      ...doc.blocks.flatMap((b) => [`## ${b.heading}`, '', b.body, '']),
      ...(doc.suggestions.some((s) => s.status === 'pending')
        ? ['## Pending suggestions', '', ...doc.suggestions.filter((s) => s.status === 'pending').map((s) => `- ${s.author}: ${s.afterText} (${s.reason})`), '']
        : []),
    ].join('\n');
    return new Response(md, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${doc.id}.md"` } });
  });

  return app;
}
