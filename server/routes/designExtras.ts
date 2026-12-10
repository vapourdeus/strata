import fs from 'node:fs';
import { Hono } from 'hono';
import { z } from 'zod';
import type { BlueprintDoc, ContextDoc, Project } from '../../src/types/strata';
import { requireOwner } from '../access/routes';
import type { AppContext } from '../context';
import { computeBlueprintDrift } from '../floorplan/drift';
import { gitEnv } from '../runners/worktrees';
import { run, uid } from '../util';

const MAX_VERSIONS_PER_DOC = 50;

export interface ContextVersionSnapshot {
  id: string;
  docId: string;
  createdAt: string;
  author: string;
  title: string;
  summary: string;
  blocks: { heading: string; body: string }[];
}

const versionBodySchema = z.object({
  title: z.string().optional(),
  summary: z.string().optional(),
  blocks: z.array(z.object({ heading: z.string(), body: z.string() })).optional(),
  author: z.string().optional(),
});

function versionKey(docId: string): string {
  return `ctxVersions:${docId}`;
}

export function designExtrasRoutes(ctx: AppContext) {
  const app = new Hono();

  // List stored snapshots for a Context document (newest first)
  app.get('/context/:docId/versions', async (c) => {
    const docId = c.req.param('docId');
    const versions = (await ctx.store.getSetting<ContextVersionSnapshot[]>(versionKey(docId))) ?? [];
    return c.json({ versions });
  });

  // Save a snapshot for a Context document (capped at 50 per doc)
  app.post('/context/:docId/versions', async (c) => {
    const docId = c.req.param('docId');
    const parsed = versionBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid version payload' }, 400);

    const existingDoc = (await ctx.store.get('contextDocs', docId)) as ContextDoc | undefined;
    const body = parsed.data;
    const title = body.title ?? existingDoc?.title ?? '';
    const summary = body.summary ?? existingDoc?.summary ?? '';
    const blocks = body.blocks ?? existingDoc?.blocks ?? [];
    const author = body.author?.trim() || existingDoc?.updatedBy || 'Workspace';

    if (!existingDoc && body.blocks === undefined && body.title === undefined) {
      return c.json({ error: 'Context document not found' }, 404);
    }

    const existing = (await ctx.store.getSetting<ContextVersionSnapshot[]>(versionKey(docId))) ?? [];
    const snapshot: ContextVersionSnapshot = {
      id: uid('ctxv'),
      docId,
      createdAt: new Date().toISOString(),
      author,
      title,
      summary,
      blocks: blocks.map((b) => ({ heading: b.heading, body: b.body })),
    };

    const next = [snapshot, ...existing].slice(0, MAX_VERSIONS_PER_DOC);
    await ctx.store.setSetting(versionKey(docId), next);
    return c.json({ version: snapshot, versions: next }, 201);
  });

  // Blueprints drift detection against the project's local git repository
  app.get('/projects/:projectId/blueprints/drift', async (c) => {
    if (!requireOwner(c)) {
      return c.json({ error: 'Only the workspace owner can check repository drift' }, 403);
    }

    const projectId = c.req.param('projectId');
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);

    if (!project.repoPath || !fs.existsSync(project.repoPath)) {
      return c.json({
        hasRepo: false,
        drift: null,
        message: 'No local repository is linked to this project.',
      });
    }

    const res = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: project.repoPath,
      env: gitEnv(),
    });
    if (res.code !== 0) {
      return c.json({ error: res.stderr.trim() || 'Could not list repository files' }, 500);
    }

    const repoFiles = res.stdout.split(/\r?\n/).filter(Boolean);
    const allBps = (await ctx.store.all('blueprints')) as BlueprintDoc[];
    const projectBps = allBps.filter((b) => b.projectId === projectId);
    const blueprintPaths = projectBps.flatMap((b) => b.files ?? []);

    const drift = computeBlueprintDrift(blueprintPaths, repoFiles);
    return c.json({
      hasRepo: true,
      repoPath: project.repoPath,
      drift,
    });
  });

  return app;
}
