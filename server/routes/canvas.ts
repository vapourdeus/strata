import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import { RUNNERS } from '../../src/lib/runners';
import type { CanvasBoard, CanvasEdge, CanvasNode, CanvasRoomMessage, Change, DriveFileItem, Project } from '../../src/types/strata';
import { mimeFor } from '../app';
import { assetDir, generateArtifact } from '../canvas/generate';
import { background, commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import { kindFor, previewFor, writeStoredFile } from '../files/storage';
import { mirrorAfterLocalChange } from '../integrations/mirror';
import { uid } from '../util';

const modelIds = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const generateSchema = z.object({
  boardId: z.string(),
  prompt: z.string().min(1).max(2000),
  kind: z.enum(['note', 'wireframe', 'visual', 'file']),
  modelId: modelIds.default('claude-opus'),
  fileFormat: z.enum(['pdf', 'txt', 'md', 'csv', 'html']).optional(),
  authorName: z.string().max(60).default('Teammate'),
  /** Skip the echo of the prompt into Room chat when it was already posted there. */
  fromRoom: z.boolean().optional(),
});

const OPEN_SPOTS = [
  { x: 48, y: 376 },
  { x: 696, y: 72 },
  { x: 696, y: 386 },
  { x: 48, y: 80 },
  { x: 364, y: 72 },
];

export function openSpot(existing: CanvasNode[]) {
  for (const pos of OPEN_SPOTS) {
    if (!existing.some((n) => Math.abs(n.x - pos.x) < 230 && Math.abs(n.y - pos.y) < 190)) return pos;
  }
  return { x: 48 + (existing.length % 3) * 320, y: 90 + Math.floor(existing.length / 3) * 260 };
}

/** Create a generated card immediately (status "generating") and fill it in the background. */
export async function startGeneration(ctx: AppContext, projectId: string, input: z.infer<typeof generateSchema>, origin?: string) {
  const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
  const board = (await ctx.store.get('boards', input.boardId)) as CanvasBoard | undefined;
  if (!project || !board || board.projectId !== projectId) throw Object.assign(new Error('Board not found'), { status: 404 });
  const nodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === board.id);
  const runner = await ctx.runners.runner(input.modelId);
  const prompt = input.prompt.replace(/^@ai\s*/i, '').trim();
  const title = prompt.length > 42 ? `${prompt.slice(0, 42).trim()}...` : prompt;
  const spot = openSpot(nodes);
  const node: CanvasNode = {
    id: uid('gen'),
    projectId,
    boardId: board.id,
    title: title.charAt(0).toUpperCase() + title.slice(1),
    note: `${runner.name} is drafting "${prompt}"`,
    kind: input.kind,
    authorId: 'agent',
    generatedByModel: input.modelId,
    wireframeVariant: input.kind === 'wireframe' ? 'custom' : undefined,
    status: 'generating',
    x: spot.x,
    y: spot.y,
    votes: 1,
    milestone: project.milestones[Math.min(1, project.milestones.length - 1)] ?? '',
    comments: [],
  };
  const changes: Change[] = [upsert('nodes', node)];
  const anchor = nodes[nodes.length - 1];
  if (anchor) {
    const edge: CanvasEdge = { id: uid('ed'), projectId, boardId: board.id, from: anchor.id, to: node.id };
    changes.push(upsert('edges', edge));
  }
  if (!input.fromRoom) {
    const msg: CanvasRoomMessage = { id: uid('crm'), projectId, boardId: board.id, senderName: input.authorName, senderType: 'human', timestamp: 'Just now', text: prompt };
    changes.push(upsert('roomMessages', msg));
  }
  const out = await commit(ctx, changes, origin);

  background(ctx, 'Canvas generation', async () => {
    let done: CanvasNode;
    try {
      const art = await generateArtifact(ctx, { projectId, nodeId: node.id, prompt, kind: input.kind, format: input.fileFormat, modelId: input.modelId }, project.name);
      done = {
        ...node,
        note: input.kind === 'note' ? art.note : `Drafted by ${runner.name}: "${prompt}"`,
        status: 'ready',
        assetUrl: art.assetUrl,
        fileMeta: art.fileMeta,
      };
    } catch (e) {
      done = { ...node, status: 'error', note: `Generation failed: ${(e as Error).message.slice(0, 160)}` };
    }
    // Keep any moves or comments teammates made while the card was generating.
    const latest = (await ctx.store.get('nodes', node.id)) as CanvasNode | undefined;
    if (!latest) return;
    done = { ...done, x: latest.x, y: latest.y, votes: latest.votes, comments: latest.comments, milestone: latest.milestone };
    const reply: CanvasRoomMessage = {
      id: uid('crm'),
      projectId,
      boardId: board.id,
      senderName: runner.name,
      senderType: 'agent',
      modelId: input.modelId,
      timestamp: 'Just now',
      text:
        done.status === 'error'
          ? `Could not generate "${node.title}". ${done.note}`
          : input.kind === 'file'
            ? `Generated ${done.fileMeta?.filename} and placed it on the canvas. Click Save to Files to mirror it to cloud storage.`
            : `Generated a ${input.kind} card for "${node.title}" and linked it onto the canvas.`,
      createdNodeId: node.id,
    };
    await commit(ctx, [upsert('nodes', done), upsert('roomMessages', reply)]);
  });

  return { node, changes: out };
}

export function canvasRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/projects/:projectId/canvas/generate', async (c) => {
    const parsed = generateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
    try {
      const res = await startGeneration(ctx, c.req.param('projectId'), parsed.data, c.req.header('x-strata-client'));
      return c.json(res);
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 404);
    }
  });

  /** Room chat. Messages that start with @ai (or ask for a draft) also generate a card. */
  app.post('/projects/:projectId/canvas/room', async (c) => {
    const body = z
      .object({
        boardId: z.string(),
        text: z.string().min(1).max(4000),
        senderName: z.string().max(60).default('Teammate'),
        askModel: modelIds.optional(),
        generateKind: z.enum(['note', 'wireframe', 'visual', 'file']).optional(),
        fileFormat: z.enum(['pdf', 'txt', 'md', 'csv', 'html']).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid message' }, 400);
    const projectId = c.req.param('projectId');
    const board = (await ctx.store.get('boards', body.data.boardId)) as CanvasBoard | undefined;
    if (!board || board.projectId !== projectId) return c.json({ error: 'Board not found' }, 404);
    const msg: CanvasRoomMessage = {
      id: uid('crm'),
      projectId,
      boardId: board.id,
      senderName: body.data.senderName,
      senderType: 'human',
      timestamp: 'Just now',
      text: body.data.text,
    };
    const origin = c.req.header('x-strata-client');
    const changes = await commit(ctx, [upsert('roomMessages', msg)], origin);
    if (body.data.askModel && body.data.generateKind) {
      const gen = await startGeneration(
        ctx,
        projectId,
        {
          boardId: board.id,
          prompt: body.data.text,
          kind: body.data.generateKind,
          modelId: body.data.askModel,
          fileFormat: body.data.fileFormat ?? (body.data.generateKind === 'file' ? 'pdf' : undefined),
          authorName: body.data.senderName,
          fromRoom: true,
        },
        origin
      );
      changes.push(...gen.changes);
    }
    return c.json({ changes });
  });

  /** Promote a generated card into Files (and the cloud mirror). */
  app.post('/canvas/nodes/:nodeId/save-to-files', async (c) => {
    const node = (await ctx.store.get('nodes', c.req.param('nodeId'))) as CanvasNode | undefined;
    if (!node?.fileMeta) return c.json({ error: 'This card has no file to save' }, 400);
    const project = (await ctx.store.get('projects', node.projectId)) as Project;
    const { updatedBy } = (await c.req.json().catch(() => ({}))) as { updatedBy?: string };
    const src = node.assetUrl ? path.join(assetDir(ctx.config.dataDir, node.projectId), decodeURIComponent(node.assetUrl.split('/').pop() ?? '')) : '';
    const data = src && fs.existsSync(src) ? fs.readFileSync(src) : Buffer.from(node.fileMeta.excerpt);
    const id = uid('fl');
    const storagePath = writeStoredFile(ctx.config.dataDir, node.projectId, id, node.fileMeta.filename, data);
    const mirrored = project.cloudMirror.provider !== 'none';
    const file: DriveFileItem = {
      id,
      projectId: node.projectId,
      parentId: null,
      name: node.fileMeta.filename,
      kind: kindFor(node.fileMeta.filename),
      sizeLabel: node.fileMeta.sizeLabel,
      updatedAt: 'Just now',
      updatedBy: (await ctx.runners.runner(node.generatedByModel ?? 'claude-opus')).name ?? updatedBy ?? 'Agent',
      syncState: mirrored ? 'syncing' : 'local',
      previewText: previewFor(node.fileMeta.filename, data) ?? `${node.title}\n\n${node.fileMeta.excerpt}`,
      size: data.length,
      mimeType: mimeFor(node.fileMeta.filename),
      storagePath,
      localModified: new Date().toISOString(),
    };
    const changes = await commit(
      ctx,
      [upsert('files', file), upsert('nodes', { ...node, fileMeta: { ...node.fileMeta, savedToFiles: true } })],
      c.req.header('x-strata-client')
    );
    if (mirrored) mirrorAfterLocalChange(ctx, node.projectId);
    return c.json({ changes, file });
  });

  app.get('/assets/:projectId/:file', (c) => {
    const dir = assetDir(ctx.config.dataDir, c.req.param('projectId'));
    const name = path.basename(c.req.param('file'));
    const abs = path.join(dir, name);
    if (!fs.existsSync(abs)) return c.notFound();
    const headers: Record<string, string> = { 'content-type': mimeFor(abs), 'cache-control': 'no-cache' };
    // Generated HTML and SVG run sandboxed: no scripts, no same-origin access.
    if (/\.(html|svg)$/i.test(name)) headers['content-security-policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
    return new Response(fs.readFileSync(abs), { headers });
  });

  return app;
}
