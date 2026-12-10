/* Humans tab: topic-based team dev chats where teammates collaborate, summon AIs, and dispatch decisions. */
import { trackProjectRun } from '../agents/projectRuns';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentModelId, AgentThread, ContextDoc, HumanChannel, HumanMessage, Project, ReasoningEffort, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { reserveTaskIds } from '../taskIds';
import { upsert } from '../db/store';
import { actorId, allMembers, extractMentions, inboxItem, memberName, notify } from '../inbox';
import { projectContext } from '../projectContext';
import { executeStrataActions, extractStrataActions, stripPendingActions } from '../actions';
import { resolveAttachments } from '../files/attachments';
import { branchFor } from '../runners/worktrees';
import { prepareTaskWorktree } from '../integrations/repoFlow';
import { isoDate, tidyCopy, uid } from '../util';
import { streamReply, tryDelegateReply } from './threads';

const activeChannelRuns = new Map<string, AbortController>();

const runnerId = z.enum(['claude-opus', 'codex', 'gemini', 'fable']);
const reasoningOpt = z.enum(['low', 'medium', 'high', 'max']).optional();

/** Detect `@claude`, `@codex`, `@gemini`, `@opus`, `@ai` summons inside a Humans channel message. */
function summonedRunner(text: string, fallback: AgentModelId): AgentModelId | null {
  if (/(?:^|\s)@(claude|opus|sonnet|haiku)\b/i.test(text)) return 'claude-opus';
  if (/(?:^|\s)@(codex|gpt|openai)\b/i.test(text)) return 'codex';
  if (/(?:^|\s)@(gemini|google)\b/i.test(text)) return 'gemini';
  if (/(?:^|\s)@(ai|agent)\b/i.test(text)) return fallback;
  return null;
}

function channelTranscript(ch: HumanChannel, max = 20): string {
  return ch.messages
    .slice(-max)
    .map((m) => `${m.senderName}${m.role === 'agent' ? ' (AI)' : ''}: ${m.text}`)
    .join('\n');
}

async function broadcastChannel(ctx: AppContext, channelId: string, origin?: string) {
  const latest = await ctx.store.get('channels', channelId);
  if (!latest) return [];
  const changes = [upsert('channels', ctx.store.stripServerOnly('channels', latest))];
  ctx.hub.broadcast(changes, origin);
  return changes;
}

async function patchChannelMessage(ctx: AppContext, channelId: string, messageId: string, patch: Partial<HumanMessage>) {
  const ch = (await ctx.store.get('channels', channelId)) as HumanChannel | undefined;
  if (!ch) return;
  const existing = ch.messages.find((m) => m.id === messageId);
  if (!existing) return;
  await ctx.store.updateChild('channels', channelId, 'messages', messageId, { ...existing, ...patch }, { updatedAt: new Date().toISOString() });
  await broadcastChannel(ctx, channelId);
}

export function channelRoutes(ctx: AppContext) {
  const app = new Hono();

  /** Create a new topic channel under Humans. */
  app.post('/projects/:projectId/channels', async (c) => {
    const projectId = c.req.param('projectId');
    const project = (await ctx.store.get('projects', projectId)) as Project | undefined;
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const body = z
      .object({
        name: z.string().trim().min(1).max(48),
        topic: z.string().trim().max(160).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Name the topic channel' }, 400);
    const slug = body.data.name.toLowerCase().replace(/^#+/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'topic';
    const channel: HumanChannel = {
      id: uid('ch'),
      projectId,
      name: slug,
      topic: body.data.topic || undefined,
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    const changes = await commit(ctx, [upsert('channels', channel)], c.req.header('x-strata-client'));
    return c.json({ channel, changes });
  });

  /** Post a message to a Humans channel: routes @mentions to Inbox, triggers Delegate AI if configured, or summons an AI into the chat. */
  app.post('/channels/:channelId/messages', async (c) => {
    const ch = (await ctx.store.get('channels', c.req.param('channelId'))) as HumanChannel | undefined;
    if (!ch) return c.json({ error: 'Channel not found' }, 404);
    const attachmentSchema = z.object({
      id: z.string().max(80),
      name: z.string().max(240),
      mimeType: z.string().max(120),
      sizeLabel: z.string().max(40),
      url: z.string().max(500),
    });
    const body = z
      .object({
        text: z.string().trim().max(12_000).default(''),
        attachments: z.array(attachmentSchema).max(12).optional(),
        summonRunner: runnerId.optional(),
        reasoning: reasoningOpt,
        defaultRunner: runnerId.default('claude-opus'),
        author: z.object({ name: z.string().max(60).optional(), handle: z.string().max(60).optional(), memberId: z.string().max(40).optional() }).default({}),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || (!body.data.text && !body.data.attachments?.length)) return c.json({ error: 'Write a message' }, 400);

    const me = await actorId(ctx, c, body.data.author.memberId);
    const roster = await allMembers(ctx);
    const senderRecord = roster.find((m) => m.id === me);
    const senderName = senderRecord?.name ?? body.data.author.name ?? (await memberName(ctx, me));
    const senderHandle = senderRecord?.handle ?? body.data.author.handle;
    const mentioned = extractMentions(body.data.text, roster, me);
    const origin = c.req.header('x-strata-client');

    const humanMsg: HumanMessage = {
      id: uid('hm'),
      role: 'human',
      senderId: me,
      senderName,
      senderHandle,
      timestamp: new Date().toISOString(),
      text: body.data.text,
      ...(body.data.attachments?.length ? { attachments: body.data.attachments } : {}),
      ...(mentioned.length ? { mentions: mentioned.map((m) => m.id) } : {}),
    };

    const summon = body.data.summonRunner ?? summonedRunner(body.data.text, body.data.defaultRunner);
    const appended: HumanMessage[] = [humanMsg];
    let aiMsg: HumanMessage | undefined;
    if (summon) {
      const runnerInfo = await ctx.runners.runner(summon);
      aiMsg = {
        id: uid('hm'),
        role: 'agent',
        senderName: runnerInfo.name,
        runnerId: summon,
        timestamp: new Date().toISOString(),
        text: '',
        streaming: true,
      };
      appended.push(aiMsg);
    }

    const now = new Date().toISOString();
    for (const msg of appended) {
      await ctx.store.appendChild('channels', ch.id, 'messages', msg, { updatedAt: now });
    }
    const updatedChannel: HumanChannel = ((await ctx.store.get('channels', ch.id)) as HumanChannel | undefined) ?? {
      ...ch,
      updatedAt: now,
      messages: [...ch.messages, ...appended],
    };
    const changes = await broadcastChannel(ctx, ch.id, origin);

    // Notify every @mentioned teammate in their Inbox.
    if (mentioned.length) {
      changes.push(
        ...(await notify(
          ctx,
          mentioned.map((m) =>
            inboxItem({
              projectId: ch.projectId,
              recipientId: m.id,
              kind: 'mention',
              title: `${senderName} tagged you in #${ch.name}`,
              body: body.data.text,
              channelId: ch.id,
              senderId: me,
              senderName,
            })
          )
        ))
      );

      // If any mentioned teammate has AI Delegate auto-answer enabled for teammate questions, let their delegate respond.
      for (const m of mentioned) {
        background(ctx, 'Delegate channel reply', async () => {
          const reply = await tryDelegateReply(ctx, {
            recipientId: m.id,
            projectId: ch.projectId,
            senderName,
            questionText: body.data.text,
            sourceLabel: `Humans channel #${ch.name}`,
          });
          if (!reply) return;
          const latest = (await ctx.store.get('channels', ch.id)) as HumanChannel | undefined;
          if (!latest) return;
          const delegateMsg: HumanMessage = {
            id: uid('hm'),
            role: 'agent',
            senderName: `${m.name}'s AI (${reply.delegateModel})`,
            byDelegateFor: m.name,
            timestamp: new Date().toISOString(),
            text: reply.text,
          };
          await ctx.store.appendChild('channels', ch.id, 'messages', delegateMsg, { updatedAt: new Date().toISOString() });
          await broadcastChannel(ctx, ch.id);
          await notify(ctx, [
            inboxItem({
              projectId: ch.projectId,
              recipientId: m.id,
              kind: 'note',
              title: `Your AI answered ${senderName} in #${ch.name}`,
              body: reply.text,
              channelId: ch.id,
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

    // Stream the summoned AI's opinion directly into the Humans group chat.
    if (summon && aiMsg) {
      const msgId = aiMsg.id;
      const reasoning = body.data.reasoning as ReasoningEffort | undefined;
      const controller = new AbortController();
      activeChannelRuns.set(msgId, controller);
      const untrack = trackProjectRun(updatedChannel.projectId, controller);
      background(ctx, 'Humans AI opinion', async () => {
        const transcript = channelTranscript(updatedChannel);
        let text = '';
        let last = 0;
        let pending: Promise<unknown> = Promise.resolve();
        try {
          const attRefs =
            body.data.attachments?.length
              ? body.data.attachments
              : updatedChannel.messages
                  .slice(-5)
                  .reverse()
                  .find((m) => m.role === 'human' && m.attachments?.length)?.attachments ?? [];
          const resolvedAttachments = await resolveAttachments(ctx, ch.projectId, attRefs);
          const res = await ctx.runners.run({
            runnerId: summon,
            reasoning,
            mode: 'chat',
            signal: controller.signal,
            memberId: me,
            attachments: resolvedAttachments,
            system: await projectContext(ctx.store, ch.projectId, { maxChars: 32_000 }),
            prompt: `You were summoned into the team discussion channel #${ch.name}${ch.topic ? ` (${ch.topic})` : ''}.\nRecent team chat:\n${transcript}\n\nGive a concise, practical answer based on the full project context.\nIMPORTANT: If the user asks you to make/show an image, visual, wireframe, or PDF HERE in this chat, use the \`generate_media\` strata-action so it attaches right inside this message (do NOT use \`create_card\` unless they explicitly asked to put a card on Canvas!).`,
            onDelta: (d) => {
              text += d;
              if (Date.now() - last > 250) {
                last = Date.now();
                const snap = stripPendingActions(text);
                pending = pending.then(() => patchChannelMessage(ctx, ch.id, msgId, { text: snap, streaming: true }));
              }
            },
            fallback: () =>
              `Reviewed #${ch.name} against your current Context, Blueprints, and Tasks. (Local mode: connect an AI account in Setup guide for live engineering opinions.)`,
          });
          await pending;
          if (controller.signal.aborted) return;
          const { cleanText, actions } = extractStrataActions(res.text || text);
          let actionNotes: string[] = [];
          let actionAttachments: HumanMessage['attachments'] = undefined;
          if (actions.length) {
            const runnerInfo = await ctx.runners.runner(summon);
            const execRes = await executeStrataActions(ctx, actions, {
              projectId: ch.projectId,
              modelId: summon,
              actorName: runnerInfo.name,
              actorId: me,
            });
            actionNotes = execRes.summaries;
            if (execRes.attachments.length) actionAttachments = execRes.attachments;
          }
          const clean = tidyCopy(cleanText);
          const summaryLines = actionNotes.map((s) => `✓ ${s}`).join('\n');
          const finalText = clean && summaryLines ? `${clean}\n\n${summaryLines}` : summaryLines || clean || 'Done.';
          await patchChannelMessage(ctx, ch.id, msgId, {
            text: finalText,
            ...(actionAttachments ? { attachments: actionAttachments } : {}),
            streaming: false,
          });
        } finally {
          activeChannelRuns.delete(msgId);
          untrack();
        }
      });
    }

    return c.json({ changes });
  });

  /** Cancel a running AI response inside a Humans channel. */
  app.post('/channels/cancel', async (c) => {
    const body = z.object({ channelId: z.string(), messageId: z.string() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Invalid cancel request' }, 400);
    activeChannelRuns.get(body.data.messageId)?.abort();
    activeChannelRuns.delete(body.data.messageId);
    const ch = (await ctx.store.get('channels', body.data.channelId)) as HumanChannel | undefined;
    if (!ch) return c.json({ ok: true, changes: [] });
    const target = ch.messages.find((m) => m.id === body.data.messageId);
    if (target) {
      await ctx.store.updateChild('channels', ch.id, 'messages', target.id, {
        ...target,
        text: target.text ? `${target.text}\n\n[Stopped]` : 'Stopped.',
        streaming: false,
      });
    }
    const changes = await broadcastChannel(ctx, ch.id, c.req.header('x-strata-client'));
    return c.json({ ok: true, changes });
  });

  /** One-click "Send AI to act": turn a Humans channel decision into a dispatched Task (worktree) or tracked Context suggestion. */
  app.post('/channels/:channelId/act', async (c) => {
    const ch = (await ctx.store.get('channels', c.req.param('channelId'))) as HumanChannel | undefined;
    if (!ch) return c.json({ error: 'Channel not found' }, 404);
    const body = z
      .object({
        action: z.enum(['task', 'context']),
        instruction: z.string().trim().min(1).max(4000),
        runnerId: runnerId.default('claude-opus'),
        reasoning: reasoningOpt,
        author: z.object({ name: z.string().max(60).optional(), memberId: z.string().max(40).optional() }).default({}),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Describe what the AI should update' }, 400);

    const me = await actorId(ctx, c, body.data.author.memberId);
    const senderName = await memberName(ctx, me);
    const origin = c.req.header('x-strata-client');
    const transcript = channelTranscript(ch, 16);

    if (body.data.action === 'context') {
      const docs = (await ctx.store.all('contextDocs')).filter((d) => d.projectId === ch.projectId);
      let doc = docs[0] as ContextDoc | undefined;
      if (!doc) {
        doc = {
          id: `CTX-${uid('doc').slice(0, 8)}`,
          projectId: ch.projectId,
          section: 'Product Overview',
          title: `Decisions from #${ch.name}`,
          updatedAt: new Date().toISOString(),
          updatedBy: senderName,
          summary: `Team decisions recorded from #${ch.name}.`,
          blocks: [{ heading: `#${ch.name}`, body: body.data.instruction }],
          suggestions: [],
          comments: [],
        };
      } else {
        doc = {
          ...doc,
          updatedAt: new Date().toISOString(),
          suggestions: [
            {
              id: uid('sug'),
              author: senderName,
              createdAt: new Date().toISOString(),
              beforeText: '',
              afterText: body.data.instruction,
              reason: `Decision from Humans #${ch.name}`,
              status: 'pending',
            },
            ...doc.suggestions,
          ],
        };
      }
      const noteMsg: HumanMessage = {
        id: uid('hm'),
        role: 'agent',
        senderName: 'Strata',
        timestamp: new Date().toISOString(),
        text: `Proposed a tracked Context update on "${doc.title}": ${body.data.instruction}`,
        linkedContextId: doc.id,
      };
      await ctx.store.appendChild('channels', ch.id, 'messages', noteMsg, { updatedAt: new Date().toISOString() });
      const changes = [
        ...(await commit(ctx, [upsert('contextDocs', doc)], origin)),
        ...(await broadcastChannel(ctx, ch.id, origin)),
      ];
      return c.json({ changes, contextId: doc.id });
    }

    // Dispatch a Task + Agent thread in a worktree using the Humans discussion as context.
    const project = (await ctx.store.get('projects', ch.projectId)) as Project;
    const { ids, release } = await reserveTaskIds(ctx, 1);
    const taskId = ids[0];
    const branch = branchFor(taskId);
    const title = body.data.instruction.length > 64 ? `${body.data.instruction.slice(0, 64)}...` : body.data.instruction;
    const task: TaskItem = {
      id: taskId,
      projectId: ch.projectId,
      title,
      milestone: project?.milestones[0] || 'Backlog',
      status: 'In progress',
      assigneeId: me,
      dueDate: isoDate(7),
      runnerId: body.data.runnerId,
      ...(body.data.reasoning ? { reasoning: body.data.reasoning } : {}),
      description: `${body.data.instruction}\n\nFrom Humans #${ch.name}.`,
      checklist: [{ id: uid('ck'), text: 'Apply decision and verify', done: false }],
      comments: [],
      branch,
      startWeek: 1,
      durationWeeks: 2,
    };
    let wt: Awaited<ReturnType<typeof prepareTaskWorktree>>;
    let thread: AgentThread & { worktreePath?: string };
    let agentMsgId: string;
    let changes: import('../../src/types/strata').Change[];
    try {
      wt = await prepareTaskWorktree(ctx, project, task, me, origin);
      const runnerInfo = await ctx.runners.runner(body.data.runnerId);
      agentMsgId = uid('m');
      thread = {
        id: uid('th'),
        projectId: ch.projectId,
        title: `${title} (${taskId})`,
        runnerId: body.data.runnerId,
        ...(body.data.reasoning ? { reasoning: body.data.reasoning } : {}),
        linkedTaskId: taskId,
        branch: wt.branch,
        worktreePath: wt.path,
        status: 'active',
        updatedAt: new Date().toISOString(),
        messages: [
          {
            id: agentMsgId,
            role: 'agent',
            senderName: runnerInfo.name,
            runnerId: body.data.runnerId,
            timestamp: new Date().toISOString(),
            text: `Dispatched from #${ch.name} for ${taskId}.`,
            streaming: true,
            linkedTaskId: taskId,
          },
        ],
      };
      const channelNote: HumanMessage = {
        id: uid('hm'),
        role: 'agent',
        senderName: runnerInfo.name,
        runnerId: body.data.runnerId,
        timestamp: new Date().toISOString(),
        text: `Dispatched ${taskId} ("${title}") on branch ${wt.branch} based on this discussion.`,
        linkedTaskId: taskId,
      };
      await ctx.store.appendChild('channels', ch.id, 'messages', channelNote, { updatedAt: new Date().toISOString() });
      changes = [
        ...(await commit(ctx, [upsert('tasks', task), upsert('threads', thread)], origin)),
        ...(await broadcastChannel(ctx, ch.id, origin)),
      ];
    } finally {
      release();
    }
    streamReply(ctx, {
      threadId: thread.id,
      messageId: agentMsgId,
      runner: body.data.runnerId,
      reasoning: body.data.reasoning,
      mode: 'task',
      taskId,
      memberId: me,
      prompt: `Decision from team discussion #${ch.name}:\n${body.data.instruction}\n\nRecent channel transcript:\n${transcript}\n\nImplement this decision in your worktree and summarize what changed.`,
    });
    return c.json({ changes, taskId, threadId: thread.id });
  });

  return app;
}
