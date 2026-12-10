import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { CanvasBoard, Change, HumanChannel, Project, TaskItem } from '../../src/types/strata';
import { brief, checkPlan, clarify, draftPlan, forge, loadBoard, resetPreview, reviseBrief, revisePlan } from '../canvas/finalize';
import { del } from '../db/store';
import { actorId, ownerMemberId } from '../inbox';
import { planImpact } from '../../src/lib/plan';
import { background, commit, type AppContext } from '../context';
import { requireOwner } from '../access/routes';
import { COLLECTIONS, upsert } from '../db/store';
import { apiKeys } from '../db/schema';
import { abortProjectRuns } from '../agents/projectRuns';
import { listSchedules, saveSchedules } from '../agents/scheduler';
import { compilePlan } from '../floorplan/compiler';
import { ensureProjectRepoSaved, githubForProject } from '../integrations/repoFlow';
import {
  addOriginAndPush,
  baseBranch,
  deleteProjectEnvFile,
  isRemoteEmpty,
  linkExistingRemote,
  listProjectEnvFiles,
  localRepoHasWork,
  projectEnvDir,
  projectRepoDir,
  pushBranch,
  saveProjectEnvFile,
} from '../runners/worktrees';
import { parseRepo } from '../integrations/github';
import { slugify, uid } from '../util';
import { INITIAL_CANVAS_BOARDS, INITIAL_CANVAS_EDGES, INITIAL_CANVAS_MESSAGES, INITIAL_CANVAS_NODES, INITIAL_PROJECTS } from '../../src/data/mockData';

const modelId = z.enum(['claude-opus', 'codex', 'gemini', 'fable']).default('claude-opus');
const answers = z.array(z.object({ question: z.string().max(300), answer: z.string().max(500) })).max(8).default([]);

const briefShape = z.object({ title: z.string(), summary: z.string().max(4000), scope: z.array(z.object({ title: z.string(), note: z.string() })) });
const planShape = z.object({
  mode: z.enum(['setup', 'add', 'update']),
  milestones: z.array(z.string().max(60)).max(16),
  tasks: z
    .array(
      z.object({
        key: z.string().max(60),
        existingId: z.string().max(40).optional(),
        title: z.string().max(120),
        description: z.string().max(1000),
        checklist: z.array(z.string().max(200)).max(12),
        milestone: z.string().max(60),
        locked: z.boolean().optional(),
        lockReason: z.string().max(80).optional(),
      })
    )
    .max(60),
});

const fail = (e: unknown) => ({ error: (e as Error).message, status: ((e as { status?: number }).status ?? 500) as 404 | 500 });

export function projectRoutes(ctx: AppContext) {
  const app = new Hono();

  /** A blank project: one empty canvas, one real git repo, one general Humans channel, and one empty agent chat. */
  app.post('/projects', async (c) => {
    const body = z.object({ name: z.string().trim().max(80).optional() }).safeParse(await c.req.json().catch(() => ({})));
    const name = (body.success && body.data.name) || 'Untitled project';
    const leadMemberId = await actorId(ctx, c).catch(() => ownerMemberId(ctx));
    const projectId = uid('prj');
    const baseProject: Project = {
      id: projectId,
      name,
      summary: 'A blank canvas. Add notes, sketches and files, then finalize into milestones.',
      floorplanSlug: '',
      milestones: [],
      isOnboarding: true,
      leadMemberId,
      cloudMirror: { provider: 'none', folderName: '', folderUrl: '', twoWayEnabled: false, lastSynced: 'Not linked' },
    };
    const { project } = await ensureProjectRepoSaved(ctx, baseProject, leadMemberId);
    const board: CanvasBoard = { id: uid('brd'), projectId: project.id, name: 'Main canvas', scope: 'initial' };
    const channel: HumanChannel = { id: uid('ch'), projectId: project.id, name: 'general', topic: `Team dev chat for ${name}`, updatedAt: new Date().toISOString(), messages: [] };
    const thread = { id: uid('th'), projectId: project.id, title: 'Project chat', runnerId: 'claude-opus' as const, status: 'idle' as const, updatedAt: new Date().toISOString(), messages: [] };
    const changes = await commit(ctx, [upsert('projects', project), upsert('boards', board), upsert('channels', channel), upsert('threads', thread)], c.req.header('x-strata-client'));
    return c.json({ project, board, channel, thread, changes });
  });

  /** Rename a project, appoint its Project Lead, or update its saved Preview start command. */
  app.patch('/projects/:projectId', async (c) => {
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const body = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        leadMemberId: z.string().max(60).optional(),
        previewCommand: z.string().max(300).optional(),
        maxConcurrentRuns: z.number().int().min(1).max(20).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid project update' }, 400);
    if (body.data.previewCommand !== undefined && !requireOwner(c)) {
      return c.json({ error: 'Only the workspace owner can change the preview start command' }, 403);
    }
    if (body.data.maxConcurrentRuns !== undefined && !requireOwner(c)) {
      return c.json({ error: 'Only the workspace owner can change the concurrent run limit' }, 403);
    }
    const next: Project = {
      ...project,
      ...(body.data.name ? { name: body.data.name } : {}),
      ...(body.data.leadMemberId !== undefined ? { leadMemberId: body.data.leadMemberId || undefined } : {}),
      ...(body.data.previewCommand !== undefined ? { previewCommand: body.data.previewCommand.trim() || undefined } : {}),
      ...(body.data.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: body.data.maxConcurrentRuns } : {}),
    };
    const changes = await commit(ctx, [upsert('projects', next)], c.req.header('x-strata-client'));
    return c.json({ project: next, changes });
  });

  /** Project env files copied into every task worktree and excluded via .git/info/exclude. */
  app.get('/projects/:projectId/env-files', async (c) => {
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    return c.json({ files: listProjectEnvFiles(ctx.config.dataDir, project.id) });
  });

  app.put('/projects/:projectId/env-files', async (c) => {
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const body = z
      .object({ name: z.string().trim().min(1).max(120).default('.env'), content: z.string().max(100_000) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid env file' }, 400);
    try {
      saveProjectEnvFile(ctx.config.dataDir, project.id, body.data.name, body.data.content);
      return c.json({ ok: true, files: listProjectEnvFiles(ctx.config.dataDir, project.id) });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  });

  app.delete('/projects/:projectId/env-files', async (c) => {
    const project = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const name = c.req.query('name');
    if (!name) return c.json({ error: 'Specify file name' }, 400);
    try {
      deleteProjectEnvFile(ctx.config.dataDir, project.id, name);
      return c.json({ ok: true, files: listProjectEnvFiles(ctx.config.dataDir, project.id) });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  });

  /** Connect GitHub for a project: create a new private repo or link an existing repo while still on its first commit. */
  app.post('/projects/:projectId/github/connect', async (c) => {
    const project0 = (await ctx.store.get('projects', c.req.param('projectId'))) as Project | undefined;
    if (!project0) return c.json({ error: 'Project not found' }, 404);
    const body = z
      .object({
        mode: z.enum(['create', 'link']),
        repoName: z.string().trim().max(100).optional(),
        repoUrl: z.string().trim().max(300).optional(),
        isPrivate: z.boolean().default(true),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid GitHub connection request' }, 400);

    const me = await actorId(ctx, c).catch(() => undefined);
    const origin = c.req.header('x-strata-client');
    const ensured = await ensureProjectRepoSaved(ctx, project0, me, origin);
    const project = ensured.project;
    const { client, token } = await githubForProject(ctx, project);
    if (!client) return c.json({ error: 'Connect GitHub in Connectors first', needsGitHubAuth: true }, 409);

    const pushActiveBranches = async (owner: string, repoNameStr: string): Promise<Change[]> => {
      const base = await baseBranch(project.repoPath!).catch(() => 'main');
      const projTasks = (await ctx.store.all('tasks')).filter(
        (t) => t.projectId === project.id && t.branch && (t.status === 'In review' || t.status === 'In progress') && !t.pr
      ) as TaskItem[];
      const extraChanges: Change[] = [];
      for (const t of projTasks) {
        if (!t.branch) continue;
        const pRes = await pushBranch({ dir: project.repoPath!, branch: t.branch, token }).catch(() => ({ ok: false }));
        if (!pRes.ok) continue;
        if (t.status === 'In review') {
          try {
            const pr = await client.createPull(owner, repoNameStr, t.branch, base, `${t.title} (${t.id})`, t.description || '');
            extraChanges.push(
              upsert('tasks', {
                ...t,
                pr: {
                  number: pr.number,
                  url: pr.url,
                  checksPassing: true,
                  checksStatus: 'passing',
                  approvedBy: [],
                  merged: false,
                  state: 'open',
                },
              })
            );
          } catch {
            /* branch pushed cleanly; PR can be opened on next sync or run */
          }
        }
      }
      return extraChanges;
    };

    if (body.data.mode === 'create') {
      const repoName = slugify(body.data.repoName || project.name || project.id, 60) || project.id;
      const created = await client.createRepo(repoName, body.data.isPrivate, project.summary || '');
      const pushed = await addOriginAndPush({ repoPath: project.repoPath!, cloneUrl: created.cloneUrl, token });
      if (!pushed.ok) return c.json({ error: pushed.error || 'Could not push repository to GitHub' }, 502);
      const updated: Project = { ...project, repoUrl: created.htmlUrl };
      const extra = await pushActiveBranches(created.owner, created.repo);
      const changes = await commit(ctx, [upsert('projects', updated), ...extra], origin);
      return c.json({ project: updated, repo: created, changes });
    }

    // Link existing repo:
    // - If the GitHub repo is empty (0 commits), safely add origin and push local main + active task branches.
    // - If the GitHub repo already has commits, refuse whenever the local repo has commits (>1), task branches, worktrees, or local edits.
    const parsed = parseRepo(body.data.repoUrl);
    if (!parsed) return c.json({ error: 'Enter a valid GitHub repository URL or owner/repo' }, 400);
    const info = await client.getRepo(parsed.owner, parsed.repo);
    const remoteEmpty = await isRemoteEmpty(info.cloneUrl, token);
    if (remoteEmpty) {
      const pushed = await addOriginAndPush({ repoPath: project.repoPath!, cloneUrl: info.cloneUrl, token });
      if (!pushed.ok) return c.json({ error: pushed.error || 'Could not push repository to GitHub' }, 502);
      const updated: Project = { ...project, repoUrl: info.htmlUrl };
      const extra = await pushActiveBranches(parsed.owner, parsed.repo);
      const changes = await commit(ctx, [upsert('projects', updated), ...extra], origin);
      return c.json({ project: updated, repo: info, changes });
    }

    const work = await localRepoHasWork(project.repoPath!);
    if (work.hasWork) {
      return c.json({ error: work.reason }, 409);
    }
    const linked = await linkExistingRemote({
      repoPath: project.repoPath!,
      cloneUrl: info.cloneUrl,
      defaultBranch: info.defaultBranch,
      token,
    });
    if (!linked.ok) return c.json({ error: linked.error || 'Could not link GitHub repository' }, linked.conflict ? 409 : 502);
    const updated: Project = { ...project, repoUrl: info.htmlUrl };
    const changes = await commit(ctx, [upsert('projects', updated)], origin);
    return c.json({ project: updated, repo: info, changes });
  });

  /** The example canvas, only when someone asks for it. A fresh install starts empty. */
  app.post('/example', async (c) => {
    const id = 'new-project';
    const existing = await ctx.store.get('projects', id);
    if (existing) return c.json({ project: existing, changes: [] });
    const pick = <T extends { projectId: string }>(items: T[]) => items.filter((x) => x.projectId === id);
    const project = { ...INITIAL_PROJECTS.find((p) => p.id === id)!, name: 'Example canvas' };
    const changes = await commit(
      ctx,
      [
        upsert('projects', project),
        ...pick(INITIAL_CANVAS_BOARDS).map((b) => upsert('boards', b)),
        ...pick(INITIAL_CANVAS_NODES).map((n) => upsert('nodes', n)),
        ...pick(INITIAL_CANVAS_EDGES).map((e) => upsert('edges', e)),
        ...pick(INITIAL_CANVAS_MESSAGES).map((m) => upsert('roomMessages', m)),
      ],
      c.req.header('x-strata-client')
    );
    return c.json({ project, changes });
  });

  app.post('/projects/:projectId/boards', async (c) => {
    const { name } = (await c.req.json().catch(() => ({}))) as { name?: string };
    const projectId = c.req.param('projectId');
    if (!name?.trim()) return c.json({ error: 'Name the canvas' }, 400);
    if (!(await ctx.store.get('projects', projectId))) return c.json({ error: 'Project not found' }, 404);
    const project = (await ctx.store.get('projects', projectId)) as Project;
    const board: CanvasBoard = { id: uid('brd'), projectId, name: name.trim().slice(0, 80), scope: project.isOnboarding ? 'initial' : 'feature' };
    const changes = await commit(ctx, [upsert('boards', board)], c.req.header('x-strata-client'));
    return c.json({ board, changes });
  });

  /** Step 1: the frontier model reads every card, file and Room chat message and asks questions (incremental on re-finalize). */
  app.post('/projects/:projectId/finalize/clarify', async (c) => {
    const body = z.object({ boardId: z.string(), modelId }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      const out = await clarify(ctx, b, body.data.modelId);
      return c.json({ questions: out.questions, warnings: out.warnings, mode: out.mode, isFeatureExpansion: b.isFeature });
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Step 2: plain-English brief (or feature delta brief) for explicit confirmation. */
  app.post('/projects/:projectId/finalize/brief', async (c) => {
    const body = z
      .object({ boardId: z.string(), modelId, projectName: z.string().max(80).default(''), answers })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      const name = body.data.projectName.trim() || b.project.name;
      return c.json({ brief: await brief(ctx, b, body.data.modelId, name, body.data.answers) });
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Interactive chat bar on Step 2 (Review project brief) to modify scope freely. */
  app.post('/projects/:projectId/finalize/revise-brief', async (c) => {
    const body = z
      .object({ boardId: z.string(), modelId, brief: briefShape, instruction: z.string().trim().min(1).max(1500) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      return c.json(await reviseBrief(ctx, b, body.data.modelId, body.data.brief, body.data.instruction));
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Step 3: the model drafts the real milestones and tasks for the team to edit. */
  app.post('/projects/:projectId/finalize/plan', async (c) => {
    const body = z.object({ boardId: z.string(), modelId, brief: briefShape }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      const plan = await draftPlan(ctx, b, body.data.modelId, body.data.brief);
      return c.json({ plan, impact: planImpact(plan, b.project, b.tasks, b.board.id, b.boardIds), boardIds: b.boardIds });
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** The chat bar under the plan. */
  app.post('/projects/:projectId/finalize/revise', async (c) => {
    const body = z.object({ boardId: z.string(), modelId, plan: planShape, instruction: z.string().trim().min(1).max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      return c.json(await revisePlan(ctx, b, body.data.modelId, { ...body.data.plan, mode: b.mode }, body.data.instruction));
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Before anything is created the model re-reads the plan, including the team's edits. */
  app.post('/projects/:projectId/finalize/check', async (c) => {
    const body = z.object({ boardId: z.string(), modelId, plan: planShape }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      const plan = { ...body.data.plan, mode: b.mode };
      return c.json({ issues: await checkPlan(ctx, b, body.data.modelId, plan), impact: planImpact(plan, b.project, b.tasks, b.board.id, b.boardIds) });
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Step 4: writes exactly the confirmed plan, plus Context and a Blueprint. */
  app.post('/projects/:projectId/finalize/forge', async (c) => {
    const body = z
      .object({
        boardId: z.string(),
        projectName: z.string().max(80).default(''),
        answers,
        brief: briefShape,
        plan: planShape,
        author: z.string().max(60).default('Teammate'),
        assigneeId: z.string().max(40).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      const b = await loadBoard(ctx, c.req.param('projectId'), body.data.boardId);
      const assigneeId = body.data.assigneeId || (await actorId(ctx, c).catch(() => ownerMemberId(ctx)));
      const res = await forge(ctx, b, {
        name: body.data.projectName,
        brief: body.data.brief,
        answers: body.data.answers,
        author: body.data.author,
        assigneeId,
        plan: body.data.plan,
      });
      let changes: Change[];
      try {
        changes = await commit(ctx, res.changes, c.req.header('x-strata-client'));
      } finally {
        res.releaseTasks?.();
      }
      const forgedProject = (await ctx.store.get('projects', b.project.id)) as Project | undefined;
      if (forgedProject && !forgedProject.repoPath) {
        const ensured = await ensureProjectRepoSaved(ctx, forgedProject, assigneeId, c.req.header('x-strata-client'));
        changes.push(...ensured.changes);
      }
      if (res.floorplan) {
        const fp = res.floorplan;
        background(ctx, 'Floorplan compile', async () => {
          const out = await compilePlan({ root: ctx.config.root, dataDir: ctx.config.dataDir, slug: fp.slug, plan: fp.plan, architecture: fp.architecture });
          if (!out.ok || !out.url) {
            ctx.hub.notice(`Floorplan compile failed: ${out.error ?? 'unknown error'}`.slice(0, 200));
            return;
          }
          const latest = (await ctx.store.get('projects', b.project.id)) as Project;
          await commit(ctx, [upsert('projects', { ...latest, floorplanSlug: out.slug, floorplanUrl: out.url })]);
        });
      }
      return c.json({ changes, createdTaskIds: res.createdTaskIds, impact: res.impact, flagged: res.flagged });
    } catch (e) {
      const f = fail(e);
      return c.json({ error: f.error }, f.status);
    }
  });

  /** Starting over is deliberate: show what goes, then delete only with an explicit confirm. */
  app.get('/projects/:projectId/reset-plan', async (c) => {
    const p = await resetPreview(ctx, c.req.param('projectId'));
    return c.json({ tasks: p.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status })), contextDocs: p.contextDocs.map((d) => d.title), blueprints: p.blueprints.map((d) => d.title) });
  });

  app.post('/projects/:projectId/reset-plan', async (c) => {
    const projectId = c.req.param('projectId');
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
    if (body.confirm !== true) return c.json({ error: 'Confirm to reset the project plan' }, 400);
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const p = await resetPreview(ctx, projectId);
    const boards = (await ctx.store.all('boards')).filter((x) => x.projectId === projectId);
    const changes = await commit(
      ctx,
      [
        ...p.tasks.map((t) => del('tasks', t.id)),
        ...p.contextDocs.map((d) => del('contextDocs', d.id)),
        ...p.blueprints.map((d) => del('blueprints', d.id)),
        ...boards.map((x) => upsert('boards', { ...x, scope: 'initial' as const, finalizedAt: undefined, finalizedHash: undefined })),
        upsert('projects', { ...project, isOnboarding: true, milestones: [] }),
      ],
      c.req.header('x-strata-client')
    );
    return c.json({ changes, removed: { tasks: p.tasks.length, contextDocs: p.contextDocs.length, blueprints: p.blueprints.length } });
  });

  /** What deleting a project removes, for the confirm step. */
  app.get('/projects/:projectId/delete', async (c) => {
    const projectId = c.req.param('projectId');
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const owned = await projectEntities(ctx, projectId);
    const count = (name: string) => owned.filter((x) => x.collection === name).length;
    return c.json({
      boards: count('boards'),
      tasks: count('tasks'),
      threads: count('threads'),
      files: count('files'),
      contextDocs: count('contextDocs'),
      blueprints: count('blueprints'),
      previews: ctx.previews?.list(projectId).filter((p) => p.state === 'running' || p.state === 'starting').length ?? 0,
      lastProject: (await ctx.store.all('projects')).length <= 1,
    });
  });

  /** Delete a project with everything that belongs to it: rows, repo, worktrees and files under the data dir, runs, Previews and schedules. */
  app.delete('/projects/:projectId', async (c) => {
    if (!requireOwner(c)) return c.json({ error: 'Only the workspace owner can delete a project' }, 403);
    const projectId = c.req.param('projectId');
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
    if (body.confirm !== true) return c.json({ error: 'Confirm to delete the project' }, 400);
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);

    // Stop anything still writing into the project before its rows go.
    const stoppedRuns = abortProjectRuns(projectId);
    const previews = ctx.previews?.list(projectId) ?? [];
    await Promise.all(previews.map((p) => ctx.previews!.stopByTarget(p.targetId).catch(() => undefined)));
    const schedules = await listSchedules(ctx);
    if (schedules.some((s) => s.projectId === projectId)) await saveSchedules(ctx, schedules.filter((s) => s.projectId !== projectId));

    const owned = await projectEntities(ctx, projectId);
    const changes = await commit(
      ctx,
      [...owned.map((x) => del(x.collection, x.id)), del('projects', projectId)],
      c.req.header('x-strata-client')
    );
    await ctx.store.db.delete(apiKeys).where(eq(apiKeys.projectId, projectId));

    const others = ((await ctx.store.all('projects')) as Project[]).filter((p) => p.id !== projectId);
    const removedDirs = removeProjectDirs(ctx.config.dataDir, project, others);
    return c.json({ changes, removed: { entities: owned.length, previews: previews.length, runs: stoppedRuns, dirs: removedDirs.length } });
  });

  return app;
}

/** Every row in a project-scoped collection that belongs to the project. */
async function projectEntities(ctx: AppContext, projectId: string): Promise<{ collection: (typeof COLLECTIONS)[number]; id: string }[]> {
  const out: { collection: (typeof COLLECTIONS)[number]; id: string }[] = [];
  for (const name of COLLECTIONS) {
    if (name === 'projects') continue;
    const rows = (await ctx.store.allInternal(name)) as { id: string; projectId?: string }[];
    for (const r of rows) if (r.projectId === projectId) out.push({ collection: name, id: r.id });
  }
  return out;
}

/** True when `child` sits strictly inside `parent`. */
const inside = (parent: string, child: string) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Remove the project's folders under the data dir. A repo is removed only when it lives under `<dataDir>/repos`
 * and no other project uses it; a folder the user linked from elsewhere on disk is never touched.
 */
export function removeProjectDirs(dataDir: string, project: Project, others: Project[]): string[] {
  const dirs = [
    projectRepoDir(dataDir, project.id),
    projectEnvDir(dataDir, project.id),
    path.join(dataDir, 'worktrees', project.id),
    path.join(dataDir, 'files', project.id),
    path.join(dataDir, 'assets', project.id),
  ];
  const repos = path.join(dataDir, 'repos');
  if (project.repoPath && inside(repos, project.repoPath) && !others.some((p) => p.repoPath && path.resolve(p.repoPath) === path.resolve(project.repoPath!))) {
    dirs.push(project.repoPath);
  }
  const slug = project.floorplanSlug;
  if (slug && /^[a-z0-9._-]+$/i.test(slug) && !others.some((p) => p.floorplanSlug === slug)) {
    dirs.push(path.join(dataDir, 'floorplans', slug), path.join(dataDir, 'floorplan-work', slug));
  }
  const removed: string[] = [];
  for (const dir of new Set(dirs.map((d) => path.resolve(d)))) {
    if (!inside(dataDir, dir) || !fs.existsSync(dir)) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}
