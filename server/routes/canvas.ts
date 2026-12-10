import { trackProjectRun } from '../agents/projectRuns';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import { RUNNERS } from '../../src/data/mockData';
import type { CanvasBoard, CanvasComment, CanvasEdge, CanvasNode, CanvasRoomMessage, Change, DriveFileItem, Project } from '../../src/types/strata';
import { mimeFor } from '../app';
import { assetDir, ensureSvgDimensions, generateArtifact } from '../canvas/generate';
import { background, commit, type AppContext } from '../context';
import { del, upsert } from '../db/store';
import { kindFor, previewFor, writeStoredFile } from '../files/storage';
import { mirrorAfterLocalChange } from '../integrations/mirror';
import { tidyCopy, uid } from '../util';
import { cardKind, inferIntent } from '../canvas/intent';
import { extractJson, projectContext } from '../projectContext';
import { actorId, allMembers, extractMentions, inboxItem, notify } from '../inbox';
import { executeStrataActions, extractStrataActions } from '../actions';
import { resolveAttachments } from '../files/attachments';
import { tryDelegateReply } from './threads';

const modelIds = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
/** Active AbortControllers for in-flight Canvas card generations & Room chat replies, keyed by entity id. */
const activeRuns = new Map<string, AbortController>();

const chatAttachmentSchema = z.object({
  id: z.string().max(80),
  name: z.string().max(240),
  mimeType: z.string().max(120),
  sizeLabel: z.string().max(40),
  url: z.string().max(500),
});

const generateSchema = z.object({
  boardId: z.string(),
  prompt: z.string().max(2000).default(''),
  /** Leave out to let Strata work it out from the words. */
  kind: z.enum(['note', 'wireframe', 'visual', 'file']).optional(),
  modelId: modelIds.default('claude-opus'),
  accountId: z.string().max(80).optional(),
  fileFormat: z.enum(['pdf', 'txt', 'md', 'csv', 'html']).optional(),
  authorName: z.string().max(60).default('Teammate'),
  /** Optional files/media attached from the Canvas center prompt bar. */
  attachments: z.array(chatAttachmentSchema).max(12).optional(),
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
export async function startGeneration(ctx: AppContext, projectId: string, raw: z.infer<typeof generateSchema>, origin?: string) {
  const input = { ...raw, ...(raw.kind ? { kind: raw.kind } : cardKind(raw.prompt)) } as z.infer<typeof generateSchema> & { kind: CanvasNode['kind'] };
  if (input.kind === 'file' && !input.fileFormat) input.fileFormat = 'pdf';
  const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
  const board = (await ctx.store.get('boards', input.boardId)) as CanvasBoard | undefined;
  if (!project || !board || board.projectId !== projectId) throw Object.assign(new Error('Board not found'), { status: 404 });
  const nodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === board.id);
  const runner = await ctx.runners.runner(input.modelId);
  const promptRaw = input.prompt.replace(/^@ai\s*/i, '').trim();
  const prompt = promptRaw || (input.attachments?.length ? `Summarize ${input.attachments.map((a) => a.name).join(', ')}` : 'New card');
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
  const promptLower = prompt.toLowerCase();
  const mentionedNode = nodes.find((n) => n.title.length >= 4 && promptLower.includes(n.title.toLowerCase()));
  const anchor = mentionedNode ?? nodes[nodes.length - 1];
  if (anchor) {
    const edge: CanvasEdge = { id: uid('ed'), projectId, boardId: board.id, from: anchor.id, to: node.id };
    changes.push(upsert('edges', edge));
  }
  if (!input.fromRoom) {
    const msg: CanvasRoomMessage = {
      id: uid('crm'),
      projectId,
      boardId: board.id,
      senderName: input.authorName,
      senderType: 'human',
      timestamp: new Date().toISOString(),
      text: prompt,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    };
    changes.push(upsert('roomMessages', msg));
  }
  const out = await commit(ctx, changes, origin);

  const controller = new AbortController();
  activeRuns.set(node.id, controller);
  const untrackNode = trackProjectRun(node.projectId, controller);
  background(ctx, 'Canvas generation', async () => {
    let done: CanvasNode;
    try {
      const resolvedAttachments = await resolveAttachments(ctx, projectId, input.attachments);
      const art = await generateArtifact(
        ctx,
        {
          projectId,
          nodeId: node.id,
          prompt,
          kind: input.kind,
          format: input.fileFormat,
          modelId: input.modelId,
          accountId: input.accountId,
          signal: controller.signal,
          attachments: resolvedAttachments,
        },
        project.name
      );
      if (controller.signal.aborted) return;
      done = {
        ...node,
        note: input.kind === 'note' ? art.note : `Drafted by ${runner.name}: "${prompt}"`,
        status: 'ready',
        assetUrl: art.assetUrl,
        fileMeta: art.fileMeta,
      };
    } catch (e) {
      if (controller.signal.aborted) return;
      done = { ...node, status: 'error', note: `Generation failed: ${(e as Error).message.slice(0, 160)}` };
    } finally {
      activeRuns.delete(node.id);
      untrackNode();
    }
    if (controller.signal.aborted) return;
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
      timestamp: new Date().toISOString(),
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

/**
 * The AI answers in Room chat. A "thinking" message goes out at once so everyone sees it working;
 * it never places a card itself, only suggests one for someone to add.
 */
export async function replyInRoom(
  ctx: AppContext,
  projectId: string,
  boardId: string,
  modelId: z.infer<typeof modelIds>,
  origin?: string,
  accountId?: string
) {
  const runner = await ctx.runners.runner(modelId);
  const pending: CanvasRoomMessage = {
    id: uid('crm'),
    projectId,
    boardId,
    senderName: runner.name,
    senderType: 'agent',
    modelId,
    timestamp: new Date().toISOString(),
    text: '',
    status: 'thinking',
  };
  const changes = await commit(ctx, [upsert('roomMessages', pending)], origin);
  const controller = new AbortController();
  activeRuns.set(pending.id, controller);
  const untrackReply = trackProjectRun(pending.projectId, controller);
  background(ctx, 'Room chat reply', async () => {
    let done: CanvasRoomMessage;
    try {
      const all = await ctx.store.all('roomMessages');
      const history = all.filter((m) => m.boardId === boardId && m.id !== pending.id && m.status !== 'thinking').slice(-20);
      const cards = (await ctx.store.all('nodes')).filter((n) => n.boardId === boardId);
      // Resolve attachments from the latest message (or recent human messages so immediate follow-ups can still reference an uploaded PDF/image).
      const latestMsg = history[history.length - 1];
      const recentAttRefs = [
        ...(latestMsg?.attachments ?? []),
        ...(!latestMsg?.attachments?.length
          ? history
              .slice(-5)
              .reverse()
              .find((m) => m.senderType === 'human' && m.attachments?.length)?.attachments ?? []
          : []),
      ];
      const resolvedAttachments = await resolveAttachments(ctx, projectId, recentAttRefs);
      const res = await ctx.runners.run({
        runnerId: modelId,
        accountId,
        mode: 'chat',
        signal: controller.signal,
        attachments: resolvedAttachments,
        system: await projectContext(ctx.store, projectId, { maxChars: 32_000 }),
        prompt: `You are in the team's Room chat beside a design canvas (boardId: ${boardId}). Answer the latest message briefly and plainly, like a helpful teammate.
If the user explicitly asks you to perform a workspace action (create/regenerate/delete a card, save an asset to Files, create/update a Task, propose a Context update, or post to a Humans channel), include \`\`\`strata-action JSON blocks so Strata executes them immediately!
Otherwise, if you are just answering a question and a card might help, you can return JSON: {"reply":"your answer","card":{"kind":"note|wireframe|visual|file","title":"short","note":"one or two sentences"} or null}.

Cards on this canvas:
${cards.map((n) => `- ${n.id} [${n.kind}] "${n.title}": ${n.note.slice(0, 160)}`).join('\n') || '- none yet'}

Chat so far:
${history.map((m) => `${m.senderName}${m.replyTo ? ` (replying to ${m.replyTo.senderName}: "${m.replyTo.text.slice(0, 120)}")` : ''}: ${m.text}${m.attachments?.length ? ` [Attached: ${m.attachments.map((a) => `${a.name} (${a.mimeType})`).join(', ')}]` : ''}`).join('\n')}`,
        fallback: () =>
          JSON.stringify({ reply: 'I can answer once an AI account is connected. Open Setup guide in the sidebar to connect Claude, ChatGPT or Gemini.', card: null }),
      });
      if (controller.signal.aborted) return;
      const { cleanText, actions } = extractStrataActions(res.text);
      let actionNotes: string[] = [];
      let actionAttachments: CanvasRoomMessage['attachments'] = undefined;
      if (actions.length) {
        const execRes = await executeStrataActions(ctx, actions, {
          projectId,
          boardId,
          modelId,
          accountId,
          actorName: runner.name,
        });
        actionNotes = execRes.summaries;
        if (execRes.attachments.length) actionAttachments = execRes.attachments;
      }
      const parsed = !actions.length ? extractJson<{ reply?: string; card?: { kind?: string; title?: string; note?: string } | null }>(cleanText) : undefined;
      let text = tidyCopy(String(parsed?.reply ?? cleanText ?? '')).slice(0, 4000);
      if (actionNotes.length) {
        const summaryLines = actionNotes.map((s) => `✓ ${s}`).join('\n');
        text = text ? `${text}\n\n${summaryLines}` : summaryLines;
      }
      if (!text) text = 'Done.';
      const card = parsed?.card && parsed.card.title ? parsed.card : undefined;
      const kinds = ['note', 'wireframe', 'visual', 'file'] as const;
      done = {
        ...pending,
        status: undefined,
        text,
        ...(actionAttachments ? { attachments: actionAttachments } : {}),
        ...(card
          ? {
              suggestedCard: {
                kind: kinds.includes(card.kind as (typeof kinds)[number]) ? (card.kind as (typeof kinds)[number]) : 'note',
                title: tidyCopy(String(card.title)).slice(0, 80),
                note: tidyCopy(String(card.note ?? '')).slice(0, 400),
              },
            }
          : {}),
      };
    } catch (e) {
      if (controller.signal.aborted) return;
      done = { ...pending, status: 'error', text: `Could not answer: ${(e as Error).message.slice(0, 200)}` };
    } finally {
      activeRuns.delete(pending.id);
      untrackReply();
    }
    if (controller.signal.aborted) return;
    await commit(ctx, [upsert('roomMessages', done)]);
  });
  return { message: pending, changes };
}

export function canvasRoutes(ctx: AppContext) {
  const app = new Hono();

  app.post('/projects/:projectId/canvas/generate', async (c) => {
    const parsed = generateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || (!parsed.data.prompt.trim() && !parsed.data.attachments?.length)) {
      return c.json({ error: parsed.success ? 'Write a prompt or attach a file' : parsed.error.issues[0]?.message ?? 'Invalid request' }, 400);
    }
    try {
      const projectId = c.req.param('projectId');
      const origin = c.req.header('x-strata-client');
      // A question gets an answer in Room chat, not a card, unless a card type was picked on purpose.
      if (!parsed.data.kind && parsed.data.prompt.trim() && inferIntent(parsed.data.prompt).action === 'answer') {
        const board = (await ctx.store.get('boards', parsed.data.boardId)) as CanvasBoard | undefined;
        if (!board || board.projectId !== projectId) return c.json({ error: 'Board not found' }, 404);
        const ask: CanvasRoomMessage = {
          id: uid('crm'),
          projectId,
          boardId: board.id,
          senderName: parsed.data.authorName,
          senderType: 'human',
          timestamp: new Date().toISOString(),
          text: parsed.data.prompt.replace(/^@ai\s*/i, ''),
          ...(parsed.data.attachments?.length ? { attachments: parsed.data.attachments } : {}),
        };
        const changes = await commit(ctx, [upsert('roomMessages', ask)], origin);
        const r = await replyInRoom(ctx, projectId, board.id, parsed.data.modelId, origin, parsed.data.accountId);
        return c.json({ answered: true, changes: [...changes, ...r.changes] });
      }
      const res = await startGeneration(ctx, projectId, parsed.data, origin);
      return c.json(res);
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 404);
    }
  });

  /** Room chat. The AI replies when asked (Ask AI, @ai/@claude/@codex/@gemini, or always in solo mode) and never places cards on its own. */
  app.post('/projects/:projectId/canvas/room', async (c) => {
    const attachmentSchema = z.object({
      id: z.string().max(80),
      name: z.string().max(240),
      mimeType: z.string().max(120),
      sizeLabel: z.string().max(40),
      url: z.string().max(500),
    });
    const body = z
      .object({
        boardId: z.string(),
        text: z.string().max(12_000).default(''),
        replyTo: z.object({ id: z.string().max(80), senderName: z.string().max(80), text: z.string().max(400) }).optional(),
        attachments: z.array(attachmentSchema).max(12).optional(),
        senderName: z.string().max(60).default('Teammate'),
        askAi: z.boolean().optional(),
        modelId: modelIds.optional(),
        accountId: z.string().max(80).optional(),
        /** Older clients. */
        askModel: modelIds.optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || (!body.data.text.trim() && !body.data.attachments?.length)) return c.json({ error: 'Invalid message' }, 400);
    const projectId = c.req.param('projectId');
    const board = (await ctx.store.get('boards', body.data.boardId)) as CanvasBoard | undefined;
    if (!board || board.projectId !== projectId) return c.json({ error: 'Board not found' }, 404);
    const msg: CanvasRoomMessage = {
      id: uid('crm'),
      projectId,
      boardId: board.id,
      senderName: body.data.senderName,
      senderType: 'human',
      timestamp: new Date().toISOString(),
      text: body.data.text,
      ...(body.data.replyTo ? { replyTo: body.data.replyTo } : {}),
      ...(body.data.attachments?.length ? { attachments: body.data.attachments } : {}),
    };
    const origin = c.req.header('x-strata-client');
    const changes = await commit(ctx, [upsert('roomMessages', msg)], origin);
    const me = await actorId(ctx, c).catch(() => undefined);
    const roster = await allMembers(ctx);
    const mentioned = extractMentions(body.data.text, roster, me);
    if (mentioned.length) {
      changes.push(
        ...(await notify(
          ctx,
          mentioned.map((m) =>
            inboxItem({
              projectId,
              recipientId: m.id,
              kind: 'mention',
              title: `${body.data.senderName} tagged you in Canvas chat`,
              body: body.data.text,
              boardId: board.id,
              messageId: msg.id,
              senderId: me,
              senderName: body.data.senderName,
            })
          )
        ))
      );
      for (const m of mentioned) {
        background(ctx, 'Delegate canvas reply', async () => {
          const reply = await tryDelegateReply(ctx, {
            recipientId: m.id,
            projectId,
            senderName: body.data.senderName,
            questionText: body.data.text,
            sourceLabel: `Canvas "${board.name}" room chat`,
          });
          if (!reply) return;
          const aiMsg: CanvasRoomMessage = {
            id: uid('crm'),
            projectId,
            boardId: board.id,
            senderName: `${m.name}'s AI`,
            senderType: 'agent',
            timestamp: new Date().toISOString(),
            text: reply.text,
          };
          await commit(ctx, [upsert('roomMessages', aiMsg)]);
          await notify(ctx, [
            inboxItem({
              projectId,
              recipientId: m.id,
              kind: 'note',
              title: `Your AI answered ${body.data.senderName} in Canvas chat`,
              body: reply.text,
              boardId: board.id,
              aiAnswer: true,
              aiMeta: {
                delegateModel: reply.delegateModel,
                matchedRule: reply.matchedRule,
                rationale: reply.rationale,
                questionPrompt: body.data.text,
              },
            }),
          ]);
        });
      }
    }
    const aiTag = body.data.text.match(/(?:^|\s)@(ai|claude|codex|gemini)\b/i)?.[1]?.toLowerCase();
    const taggedModel: z.infer<typeof modelIds> | undefined =
      aiTag === 'claude' ? 'claude-opus' : aiTag === 'codex' ? 'codex' : aiTag === 'gemini' ? 'gemini' : undefined;
    const wantsAi = body.data.askAi || !!body.data.askModel || !!aiTag;
    if (wantsAi) {
      const targetModel = taggedModel ?? body.data.modelId ?? body.data.askModel ?? 'claude-opus';
      const r = await replyInRoom(ctx, projectId, board.id, targetModel, origin, body.data.accountId);
      changes.push(...r.changes);
    }
    return c.json({ changes });
  });

  /** Cancel an in-flight Canvas Room chat reply or Canvas card generation. */
  app.post('/canvas/cancel', async (c) => {
    const body = z
      .object({ messageId: z.string().optional(), nodeId: z.string().optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || (!body.data.messageId && !body.data.nodeId)) {
      return c.json({ error: 'Specify messageId or nodeId to cancel' }, 400);
    }
    const origin = c.req.header('x-strata-client');
    const out: Change[] = [];
    if (body.data.messageId) {
      activeRuns.get(body.data.messageId)?.abort();
      activeRuns.delete(body.data.messageId);
      const msg = (await ctx.store.get('roomMessages', body.data.messageId)) as CanvasRoomMessage | undefined;
      if (msg && msg.status === 'thinking') {
        out.push(upsert('roomMessages', { ...msg, status: 'error', text: 'Stopped.' }));
      }
    }
    if (body.data.nodeId) {
      activeRuns.get(body.data.nodeId)?.abort();
      activeRuns.delete(body.data.nodeId);
      const node = (await ctx.store.get('nodes', body.data.nodeId)) as CanvasNode | undefined;
      if (node && node.status === 'generating') {
        out.push(del('nodes', node.id));
        const edges = (await ctx.store.all('edges')).filter((e) => e.from === node.id || e.to === node.id);
        for (const e of edges) out.push(del('edges', e.id));
      }
    }
    const changes = out.length ? await commit(ctx, out, origin) : [];
    return c.json({ ok: true, changes });
  });

  /** Comment on a canvas card: supports @teammate Inbox notifications AND @ai/@claude/@codex/@gemini replies on the card. */
  app.post('/canvas/nodes/:nodeId/comments', async (c) => {
    const node = (await ctx.store.get('nodes', c.req.param('nodeId'))) as CanvasNode | undefined;
    if (!node) return c.json({ error: 'Card not found' }, 404);
    const body = z
      .object({
        text: z.string().trim().min(1).max(4000),
        modelId: modelIds.default('claude-opus'),
        accountId: z.string().max(80).optional(),
        author: z.object({ name: z.string().max(60).optional(), memberId: z.string().max(40).optional() }).default({}),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Write a comment' }, 400);
    const me = await actorId(ctx, c, body.data.author.memberId).catch(() => body.data.author.memberId ?? 'teammate');
    const roster = await allMembers(ctx);
    const authorName = roster.find((m) => m.id === me)?.name ?? body.data.author.name ?? 'Teammate';
    const origin = c.req.header('x-strata-client');

    const comment = { id: uid('cm'), authorId: me, authorName, text: body.data.text };
    const aiTag = body.data.text.match(/(?:^|\s)@(ai|claude|codex|gemini)\b/i)?.[1]?.toLowerCase();
    const taggedModel: z.infer<typeof modelIds> | undefined =
      aiTag === 'claude' ? 'claude-opus' : aiTag === 'codex' ? 'codex' : aiTag === 'gemini' ? 'gemini' : undefined;
    const targetModel = taggedModel ?? body.data.modelId;

    const pendingId = aiTag ? uid('cm') : undefined;
    const runner = aiTag ? await ctx.runners.runner(targetModel) : undefined;
    await ctx.store.appendChild('nodes', node.id, 'comments', comment);
    if (pendingId && runner) {
      await ctx.store.appendChild('nodes', node.id, 'comments', { id: pendingId, authorId: 'agent', authorName: `${runner.name} (AI)`, text: 'Thinking...' });
    }
    const latestNode = await ctx.store.get('nodes', node.id);
    const changes: Change[] = latestNode ? [upsert('nodes', ctx.store.stripServerOnly('nodes', latestNode))] : [];
    if (changes.length) ctx.hub.broadcast(changes, origin);

    const mentioned = extractMentions(body.data.text, roster, me);
    if (mentioned.length) {
      changes.push(
        ...(await notify(
          ctx,
          mentioned.map((m) =>
            inboxItem({
              projectId: node.projectId,
              recipientId: m.id,
              kind: 'mention',
              title: `${authorName} tagged you on "${node.title}"`,
              body: body.data.text,
              boardId: node.boardId,
              messageId: node.id,
              senderId: me,
              senderName: authorName,
            })
          )
        ))
      );
      for (const m of mentioned) {
        background(ctx, 'Delegate card comment reply', async () => {
          const reply = await tryDelegateReply(ctx, {
            recipientId: m.id,
            projectId: node.projectId,
            senderName: authorName,
            questionText: body.data.text,
            sourceLabel: `Canvas card "${node.title}"`,
          });
          if (!reply) return;
          const latest = (await ctx.store.get('nodes', node.id)) as CanvasNode | undefined;
          if (!latest) return;
          await ctx.store.appendChild('nodes', node.id, 'comments', { id: uid('cm'), authorId: 'agent', authorName: `${m.name}'s AI`, text: reply.text });
          const refreshed = await ctx.store.get('nodes', node.id);
          if (refreshed) ctx.hub.broadcast([upsert('nodes', ctx.store.stripServerOnly('nodes', refreshed))]);
        });
      }
    }

    if (aiTag && pendingId && runner) {
      background(ctx, 'Canvas card AI comment', async () => {
        let replyText = '';
        let replyAttachments: CanvasComment['attachments'] = undefined;
        try {
          const res = await ctx.runners.run({
            runnerId: targetModel,
            accountId: body.data.accountId,
            mode: 'chat',
            system: await projectContext(ctx.store, node.projectId, { maxChars: 32_000 }),
            prompt: `You are replying directly inside the comments of Canvas card ${node.id}.
Your reply text is posted directly as a comment in Strata (never try to use Chrome or external browser tools).
Card ID: ${node.id}
Card title: ${node.title}
Card type: ${node.kind}
Card notes:
${node.note}

Comments so far:
${[...node.comments, comment].map((cm) => `${cm.authorName}: ${cm.text}`).join('\n')}

IMPORTANT:
- If ${authorName} asks you to generate/show an image, poster, visual, or PDF HERE in these comments, emit \`generate_media\` so the preview renders inline right inside this comment (never auto-saved to Files unless they explicitly ask to save it to Files!).
- If they ask you to redraw this card itself, save it to Files, link cards, or create/edit tasks, emit the matching \`\`\`strata-action JSON block so Strata executes it right now!`,
            fallback: () => 'Connect an AI account in Setup guide or Settings -> AI accounts for live model replies on canvas cards.',
          });
          const { cleanText, actions } = extractStrataActions(res.text);
          let actionNotes: string[] = [];
          if (actions.length) {
            const execRes = await executeStrataActions(ctx, actions, {
              projectId: node.projectId,
              boardId: node.boardId,
              defaultNodeId: node.id,
              modelId: targetModel,
              accountId: body.data.accountId,
              actorName: runner.name,
              actorId: me,
            });
            actionNotes = execRes.summaries;
            if (execRes.attachments.length) replyAttachments = execRes.attachments;
          }
          const clean = tidyCopy(cleanText).slice(0, 3000);
          const summaryLines = actionNotes.map((s) => `✓ ${s}`).join('\n');
          replyText = clean && summaryLines ? `${clean}\n\n${summaryLines}` : summaryLines || clean || 'Done.';
        } catch (e) {
          replyText = `Could not reply: ${(e as Error).message.slice(0, 200)}`;
        }
        const latest = (await ctx.store.get('nodes', node.id)) as CanvasNode | undefined;
        if (!latest) return;
        const existing = latest.comments.find((cm) => cm.id === pendingId);
        if (!existing) return;
        await ctx.store.updateChild('nodes', node.id, 'comments', pendingId, {
          ...existing,
          text: replyText,
          ...(replyAttachments ? { attachments: replyAttachments } : {}),
        });
        const refreshed = await ctx.store.get('nodes', node.id);
        if (refreshed) ctx.hub.broadcast([upsert('nodes', ctx.store.stripServerOnly('nodes', refreshed))]);
      });
    }

    return c.json({ changes });
  });

  /** Add a card the AI suggested in Room chat. Keeps `suggestedCard` so if deleted, you can add it again! */
  app.post('/canvas/room/:messageId/add-card', async (c) => {
    const msg = (await ctx.store.get('roomMessages', c.req.param('messageId'))) as CanvasRoomMessage | undefined;
    if (!msg?.suggestedCard) return c.json({ error: 'No card to add' }, 404);
    const origin = c.req.header('x-strata-client');
    const card = msg.suggestedCard;
    if (card.kind !== 'note') {
      const gen = await startGeneration(
        ctx,
        msg.projectId,
        { boardId: msg.boardId, prompt: `${card.title}. ${card.note}`, kind: card.kind, modelId: msg.modelId ?? 'claude-opus', authorName: 'Teammate', fromRoom: true },
        origin
      );
      const changes = await commit(ctx, [upsert('roomMessages', { ...msg, createdNodeId: gen.node.id })], origin);
      return c.json({ node: gen.node, changes: [...gen.changes, ...changes] });
    }
    const nodes = (await ctx.store.all('nodes')).filter((n) => n.boardId === msg.boardId);
    const project = (await ctx.store.get('projects', msg.projectId)) as Project;
    const spot = openSpot(nodes);
    const node: CanvasNode = {
      id: uid('nd'),
      projectId: msg.projectId,
      boardId: msg.boardId,
      title: card.title,
      note: card.note,
      kind: 'note',
      authorId: 'agent',
      generatedByModel: msg.modelId,
      x: spot.x,
      y: spot.y,
      votes: 0,
      milestone: project?.milestones[0] ?? '',
      comments: [],
    };
    const changes = await commit(ctx, [upsert('nodes', node), upsert('roomMessages', { ...msg, createdNodeId: node.id })], origin);
    return c.json({ node, changes });
  });

  /** Promote a generated card into Files (and the cloud mirror). */
  app.post('/canvas/nodes/:nodeId/save-to-files', async (c) => {
    const node = (await ctx.store.get('nodes', c.req.param('nodeId'))) as CanvasNode | undefined;
    if (!node?.fileMeta) return c.json({ error: 'This card has no file to save' }, 400);
    const project = (await ctx.store.get('projects', node.projectId)) as Project;
    const { updatedBy } = (await c.req.json().catch(() => ({}))) as { updatedBy?: string };
    const rawAsset = node.assetUrl ? path.basename(decodeURIComponent(node.assetUrl.split('/').pop() ?? '')) : '';
    const dir = path.resolve(assetDir(ctx.config.dataDir, node.projectId));
    const src = rawAsset ? path.resolve(dir, rawAsset) : '';
    const safeSrc = src && src.startsWith(dir + path.sep) && fs.existsSync(src) ? src : '';
    const data = safeSrc ? fs.readFileSync(safeSrc) : Buffer.from(node.fileMeta.excerpt);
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
      updatedAt: new Date().toISOString(),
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

  /** Explicitly save an inline generated chat asset into the project's Files tab. */
  app.post('/projects/:projectId/files/from-asset', async (c) => {
    const projectId = c.req.param('projectId');
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const body = z
      .object({ url: z.string().min(1).max(500), name: z.string().trim().min(1).max(200), updatedBy: z.string().max(60).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid asset' }, 400);
    const rawFile = path.basename(decodeURIComponent(body.data.url.split('/').pop() ?? ''));
    const abs = path.join(assetDir(ctx.config.dataDir, projectId), rawFile);
    if (!fs.existsSync(abs)) return c.json({ error: 'Generated asset not found' }, 404);
    const data = fs.readFileSync(abs);
    const id = uid('fl');
    const filename = body.data.name;
    const storagePath = writeStoredFile(ctx.config.dataDir, projectId, id, filename, data);
    const mirrored = project.cloudMirror.provider !== 'none';
    const file: DriveFileItem = {
      id,
      projectId,
      parentId: null,
      name: filename,
      kind: kindFor(filename),
      sizeLabel: `${Math.max(1, Math.round(data.length / 1024))} KB`,
      updatedAt: new Date().toISOString(),
      updatedBy: body.data.updatedBy || 'Teammate',
      syncState: mirrored ? 'syncing' : 'local',
      previewText: previewFor(filename, data) ?? filename,
      size: data.length,
      mimeType: mimeFor(filename),
      storagePath,
      localModified: new Date().toISOString(),
    };
    const changes = await commit(ctx, [upsert('files', file)], c.req.header('x-strata-client'));
    if (mirrored) mirrorAfterLocalChange(ctx, projectId);
    return c.json({ file, changes });
  });

  app.get('/assets/:projectId/:file', (c) => {
    const projectId = c.req.param('projectId');
    if (!/^[\w-]+$/.test(projectId)) return c.notFound();
    const dir = path.resolve(assetDir(ctx.config.dataDir, projectId));
    const name = path.basename(c.req.param('file'));
    const abs = path.resolve(dir, name);
    if (!abs.startsWith(dir + path.sep) || !fs.existsSync(abs)) return c.notFound();
    let realAbs: string;
    let realDir: string;
    try {
      realDir = fs.realpathSync(dir);
      realAbs = fs.realpathSync(abs);
    } catch {
      return c.notFound();
    }
    if (!realAbs.startsWith(realDir + path.sep)) return c.notFound();
    const headers: Record<string, string> = { 'content-type': mimeFor(abs), 'cache-control': 'no-cache' };
    // Generated HTML and SVG run sandboxed: no scripts, no same-origin access.
    if (/\.(html|svg)$/i.test(name)) headers['content-security-policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
    if (/\.svg$/i.test(name)) {
      const svg = ensureSvgDimensions(fs.readFileSync(abs, 'utf8'));
      return new Response(svg, { headers });
    }
    return new Response(fs.readFileSync(abs), { headers });
  });

  return app;
}
