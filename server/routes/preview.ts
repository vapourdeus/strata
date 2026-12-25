/* Preview routes: start, inspect live logs, and stop app previews for a task worktree or project main repo. */
import fs from 'node:fs';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentThread, Project, TaskItem } from '../../src/types/strata';
import { commit, type AppContext } from '../context';
import { requireOwner } from '../access/routes';
import { upsert } from '../db/store';
import { detectStartCommand } from '../preview/manager';

type ThreadRow = AgentThread & { worktreePath?: string };

export function previewRoutes(ctx: AppContext) {
  const app = new Hono();

  app.get('/previews', (c) => {
    const projectId = c.req.query('projectId');
    return c.json({ previews: ctx.previews?.list(projectId) ?? [] });
  });

  app.get('/previews/:targetId', (c) => {
    const snap = ctx.previews?.get(c.req.param('targetId'));
    if (!snap) return c.json({ preview: null });
    return c.json({ preview: snap });
  });

  app.post('/previews/start', async (c) => {
    const body = z
      .object({
        projectId: z.string(),
        taskId: z.string().optional(),
        command: z.string().trim().max(300).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid preview request' }, 400);
    if (!ctx.previews) return c.json({ error: 'Preview service unavailable' }, 503);

    const project = (await ctx.store.get('projects', body.data.projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);

    let cwd: string | undefined;
    let targetId = `main:${project.id}`;

    if (body.data.taskId) {
      const task = (await ctx.store.get('tasks', body.data.taskId)) as TaskItem | undefined;
      if (!task) return c.json({ error: 'Task not found' }, 404);
      const thread = (await ctx.store.allInternal('threads')).find((t) => t.linkedTaskId === task.id) as ThreadRow | undefined;
      cwd = thread?.worktreePath && fs.existsSync(thread.worktreePath) ? thread.worktreePath : project.repoPath;
      targetId = task.id;
    } else {
      cwd = project.repoPath;
    }

    if (!cwd || !fs.existsSync(cwd)) {
      return c.json({ error: 'No repository directory found for this preview yet.' }, 404);
    }

    // If the user explicitly supplied a command, only the workspace owner may set and run custom shell commands.
    let command: string | null = body.data.command || null;
    if (command) {
      if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can set a custom preview command' }, 403);
      await commit(ctx, [upsert('projects', { ...project, previewCommand: command })], c.req.header('x-strata-client'));
    } else {
      command = detectStartCommand(cwd, project.previewCommand);
    }

    if (!command) {
      return c.json({ needsCommand: true, prompt: 'How do I start this app?' });
    }

    const preview = await ctx.previews.start({
      targetId,
      projectId: project.id,
      taskId: body.data.taskId,
      cwd,
      command,
    });
    return c.json({ preview });
  });

  app.post('/previews/:targetId/stop', async (c) => {
    const preview = await ctx.previews?.stopByTarget(c.req.param('targetId'));
    return c.json({ ok: true, preview: preview ?? null });
  });

  return app;
}
