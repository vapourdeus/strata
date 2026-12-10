import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentThread, CanvasRoomMessage, ContextDoc, HumanChannel, InboxItem, InboxPrefs, TaskComment, TaskItem } from '../../src/types/strata';
import { background, commit, type AppContext } from '../context';
import { upsert } from '../db/store';
import {
  actorId,
  allMembers,
  closeItems,
  extractMentions,
  inboxItem,
  memberName,
  notify,
  ownerMemberId,
  prefsFor,
  projectLeadId,
  recipientFor,
  teamAskBeforeResume,
} from '../inbox';
import { uid } from '../util';
import { aiAnswer, answerQuestion, resumeAgent, tryDelegateReply } from './threads';
import { approveTaskMerge, CONFLICT_RESUME_PROMPT, getTaskDiff } from '../integrations/repoFlow';

const author = z.object({ name: z.string().max(60).optional(), memberId: z.string().max(40).optional() }).default({});
const json = async (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => null);

export function inboxRoutes(ctx: AppContext) {
  const app = new Hono();

  /**
   * Comment on a task. "agent" sends it to the agent (also any comment that mentions @agent),
   * "assignee" puts it in the assignee's Inbox, and `@handle` mentions notify any teammate directly.
   */
  app.post('/tasks/:taskId/comments', async (c) => {
    const body = z
      .object({ text: z.string().min(1).max(8000), target: z.enum(['agent', 'assignee', 'none']).default('none'), author })
      .safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Invalid comment' }, 400);
    const task = (await ctx.store.get('tasks', c.req.param('taskId'))) as TaskItem | undefined;
    if (!task) return c.json({ error: 'Task not found' }, 404);
    const me = await actorId(ctx, c, body.data.author.memberId);
    const origin = c.req.header('x-strata-client');
    const { text, target } = body.data;
    const sender = await memberName(ctx, me);
    const comment: TaskComment = { id: uid('cm'), authorId: me, timestamp: new Date().toISOString(), body: text };
    const next: TaskItem = { ...task, comments: [...task.comments, comment], sendTarget: target };
    const changes = await commit(ctx, [upsert('tasks', next)], origin);
    let agent: string | undefined;
    if (target === 'agent' || /(^|\s)@agent\b/i.test(text)) {
      agent = await resumeAgent(ctx, { taskId: task.id, actorId: me, prompt: `${sender} commented on ${task.id}: ${text}`, origin });
    }
    const roster = await allMembers(ctx);
    const mentioned = extractMentions(text, roster, me);
    const notifiedIds = new Set<string>();
    const inboxNotes: InboxItem[] = [];
    for (const m of mentioned) {
      notifiedIds.add(m.id);
      inboxNotes.push(
        inboxItem({
          projectId: task.projectId,
          recipientId: m.id,
          kind: 'mention',
          title: `${sender} mentioned you on ${task.id}`,
          body: text,
          taskId: task.id,
          senderId: me,
          senderName: sender,
        })
      );
    }
    if (target === 'assignee' && task.assigneeId !== me && !notifiedIds.has(task.assigneeId)) {
      notifiedIds.add(task.assigneeId);
      inboxNotes.push(
        inboxItem({
          projectId: task.projectId,
          recipientId: task.assigneeId,
          kind: 'note',
          title: `${sender} commented on ${task.id}`,
          body: text,
          taskId: task.id,
          senderId: me,
          senderName: sender,
        })
      );
    }
    if (inboxNotes.length) changes.push(...(await notify(ctx, inboxNotes)));

    // If a mentioned teammate has AI Delegate enabled for teammate questions, let their delegate respond cleanly.
    for (const m of mentioned) {
      background(ctx, 'Delegate task reply', async () => {
        const reply = await tryDelegateReply(ctx, {
          recipientId: m.id,
          projectId: task.projectId,
          senderName: sender,
          questionText: text,
          sourceLabel: `task ${task.id} (${task.title})`,
        });
        if (!reply) return;
        const latest = (await ctx.store.get('tasks', task.id)) as TaskItem | undefined;
        if (!latest) return;
        const aiComment: TaskComment = { id: uid('cm'), authorId: m.id, timestamp: new Date().toISOString(), body: `[${m.name}'s AI] ${reply.text}` };
        await commit(ctx, [upsert('tasks', { ...latest, comments: [...latest.comments, aiComment] })]);
        await closeItems(ctx, (i) => i.kind === 'mention' && i.taskId === task.id && i.recipientId === m.id, m.id);
        await notify(ctx, [
          inboxItem({
            projectId: task.projectId,
            recipientId: m.id,
            kind: 'note',
            title: `Your AI answered ${sender} on ${task.id}`,
            body: reply.text,
            taskId: task.id,
            aiAnswer: true,
            aiMeta: {
              delegateModel: reply.delegateModel,
              matchedRule: reply.matchedRule,
              rationale: reply.rationale,
              questionPrompt: text,
            },
          }),
        ]);
      });
    }

    return c.json({ changes, agent });
  });

  /** View changes: returns file summary + unified diff (`git diff <base>...<branch>`) for a task. */
  app.get('/tasks/:taskId/diff', async (c) => {
    const res = await getTaskDiff(ctx, c.req.param('taskId'));
    if ('error' in res) return c.json({ error: res.error }, res.status as 400 | 404 | 500);
    return c.json(res);
  });

  /** Reviewer approves a task (real local or GitHub merge) or asks for changes. */
  app.post('/tasks/:taskId/review', async (c) => {
    const body = z
      .object({
        action: z.enum(['request-changes', 'approve']),
        note: z.string().max(8000).optional(),
        author,
      })
      .safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Invalid review action' }, 400);
    if (body.data.action === 'request-changes' && !body.data.note?.trim()) return c.json({ error: 'Write what should change' }, 400);
    const task = (await ctx.store.get('tasks', c.req.param('taskId'))) as TaskItem | undefined;
    if (!task) return c.json({ error: 'Task not found' }, 404);
    const me = await actorId(ctx, c, body.data.author.memberId);
    const origin = c.req.header('x-strata-client');

    if (body.data.action === 'approve') {
      const res = await approveTaskMerge(ctx, {
        taskId: task.id,
        actorId: me,
        note: body.data.note,
        origin,
        onConflictResume: async (t, actor) => {
          await resumeAgent(ctx, { taskId: t.id, actorId: actor, prompt: CONFLICT_RESUME_PROMPT, manual: true, origin });
        },
      });
      if (!res.ok) {
        return c.json({ error: res.error, conflict: res.conflict, blocked: res.blocked, changes: res.changes ?? [] }, res.status);
      }
      return c.json({ changes: res.changes, note: res.note, remote: res.remote });
    }

    const reviewer = await recipientFor(ctx, task);
    const owner = await ownerMemberId(ctx);
    const lead = await projectLeadId(ctx, task.projectId);
    if (me !== reviewer && me !== task.reviewerId && me !== owner && me !== lead && me !== task.assigneeId) {
      return c.json({ error: 'Only the reviewer, project lead, assignee, or owner can review this' }, 403);
    }
    const name = await memberName(ctx, me);
    const note = body.data.note!.trim();
    const comment: TaskComment = { id: uid('cm'), authorId: me, timestamp: new Date().toISOString(), body: `Requested changes: ${note}` };
    const changes = await commit(ctx, [upsert('tasks', { ...task, status: 'In progress', comments: [...task.comments, comment] })], origin);
    changes.push(...(await closeItems(ctx, (i) => i.kind === 'review' && i.taskId === task.id, me, origin)));
    if (task.assigneeId !== me) {
      changes.push(...(await notify(ctx, [inboxItem({ projectId: task.projectId, recipientId: task.assigneeId, kind: 'note', title: `${name} requested changes on ${task.id}`, body: note, taskId: task.id })])));
    }
    const agent = await resumeAgent(ctx, { taskId: task.id, actorId: me, prompt: `${name} reviewed your work on ${task.id} and requested changes:\n${note}\nMake these changes in the same worktree, run the tests and summarize.`, origin });
    return c.json({ changes, agent });
  });

  /** A held run: the assignee (or owner) approves it as is, edits it first, or drops it. */
  app.post('/tasks/:taskId/held', async (c) => {
    const body = z.object({ action: z.enum(['approve', 'discard']), prompt: z.string().max(8000).optional(), author }).safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    const task = (await ctx.store.get('tasks', c.req.param('taskId'))) as TaskItem | undefined;
    if (!task?.heldRun) return c.json({ error: 'Nothing is waiting on this task' }, 404);
    const me = await actorId(ctx, c, body.data.author.memberId);
    if (me !== task.assigneeId && me !== (await ownerMemberId(ctx))) return c.json({ error: 'Only the assignee or the owner can run this' }, 403);
    const origin = c.req.header('x-strata-client');
    const prompt = body.data.prompt?.trim() || task.heldRun.prompt;
    const changes = await commit(ctx, [upsert('tasks', { ...task, heldRun: undefined })], origin);
    changes.push(...(await closeItems(ctx, (i) => i.kind === 'held' && i.taskId === task.id, me, origin)));
    if (body.data.action === 'discard') return c.json({ changes, agent: 'discarded' });
    const agent = await resumeAgent(ctx, { taskId: task.id, actorId: me, prompt, manual: true, origin });
    return c.json({ changes, agent });
  });

  /** Inline reply to a mention or note directly from Inbox (no jumping apps or WhatsApp needed). */
  app.post('/inbox/:id/reply', async (c) => {
    const item = (await ctx.store.get('inbox', c.req.param('id'))) as InboxItem | undefined;
    if (!item) return c.json({ error: 'Inbox item not found' }, 404);
    const body = z.object({ text: z.string().trim().min(1).max(4000), author }).safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Write a reply' }, 400);
    const me = await actorId(ctx, c, body.data.author.memberId);
    const name = await memberName(ctx, me);
    const origin = c.req.header('x-strata-client');
    const text = body.data.text;
    const out = [];

    if (item.channelId) {
      const ch = (await ctx.store.get('channels', item.channelId)) as HumanChannel | undefined;
      if (ch) {
        out.push(
          upsert('channels', {
            ...ch,
            updatedAt: new Date().toISOString(),
            messages: [...ch.messages, { id: uid('hm'), role: 'human' as const, senderId: me, senderName: name, timestamp: new Date().toISOString(), text }],
          })
        );
      }
    } else if (item.taskId) {
      const task = (await ctx.store.get('tasks', item.taskId)) as TaskItem | undefined;
      if (task) {
        out.push(upsert('tasks', { ...task, comments: [...task.comments, { id: uid('cm'), authorId: me, timestamp: new Date().toISOString(), body: text }] }));
      }
    } else if (item.boardId) {
      const msg: CanvasRoomMessage = {
        id: uid('crm'),
        projectId: item.projectId,
        boardId: item.boardId,
        senderName: name,
        senderType: 'human',
        timestamp: new Date().toISOString(),
        text,
      };
      out.push(upsert('roomMessages', msg));
    }

    const now = Date.now();
    out.push(upsert('inbox', { ...item, readAt: item.readAt ?? now, doneAt: now, doneBy: me }));
    if (item.senderId && item.senderId !== me) {
      out.push(
        upsert(
          'inbox',
          inboxItem({
            projectId: item.projectId,
            recipientId: item.senderId,
            kind: 'mention',
            title: `${name} replied to you`,
            body: text,
            taskId: item.taskId,
            channelId: item.channelId,
            boardId: item.boardId,
            senderId: me,
            senderName: name,
          })
        )
      );
    }
    const changes = await commit(ctx, out, origin);
    return c.json({ changes });
  });

  /** Override/reverse an AI delegate ruling from the AI Briefing trace. */
  app.post('/inbox/:id/override', async (c) => {
    const item = (await ctx.store.get('inbox', c.req.param('id'))) as InboxItem | undefined;
    if (!item || !item.aiAnswer) return c.json({ error: 'AI briefing item not found' }, 404);
    const body = z.object({ text: z.string().trim().min(1).max(4000), author }).safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Write the corrected ruling' }, 400);
    const me = await actorId(ctx, c, body.data.author.memberId);
    const owner = await ownerMemberId(ctx);
    if (me !== item.recipientId && me !== owner) return c.json({ error: 'Only the person or owner can override this AI answer' }, 403);
    const name = await memberName(ctx, me);
    const origin = c.req.header('x-strata-client');
    const overrideText = body.data.text;
    const out = [];

    out.push(
      upsert('inbox', {
        ...item,
        readAt: item.readAt ?? Date.now(),
        doneAt: item.doneAt ?? Date.now(),
        doneBy: me,
        aiMeta: { ...item.aiMeta, overridden: true, overriddenAt: Date.now(), overrideText },
      })
    );

    if (item.threadId) {
      const thread = (await ctx.store.get('threads', item.threadId)) as AgentThread | undefined;
      if (thread) {
        out.push(
          upsert('threads', {
            ...thread,
            updatedAt: new Date().toISOString(),
            messages: [
              ...thread.messages,
              { id: uid('m'), role: 'human' as const, senderName: name, timestamp: new Date().toISOString(), text: `Override of AI answer: ${overrideText}` },
            ],
          })
        );
      }
    }
    if (item.channelId) {
      const ch = (await ctx.store.get('channels', item.channelId)) as HumanChannel | undefined;
      if (ch) {
        out.push(
          upsert('channels', {
            ...ch,
            updatedAt: new Date().toISOString(),
            messages: [...ch.messages, { id: uid('hm'), role: 'human' as const, senderId: me, senderName: name, timestamp: new Date().toISOString(), text: `Override of my AI's answer: ${overrideText}` }],
          })
        );
      }
    }
    if (item.taskId) {
      const task = (await ctx.store.get('tasks', item.taskId)) as TaskItem | undefined;
      if (task) {
        out.push(upsert('tasks', { ...task, comments: [...task.comments, { id: uid('cm'), authorId: me, timestamp: new Date().toISOString(), body: `Override of AI answer: ${overrideText}` }] }));
      }
    }
    const docs = (await ctx.store.all('contextDocs')).filter((d) => d.projectId === item.projectId);
    if (docs[0]) {
      const doc = docs[0] as ContextDoc;
      out.push(
        upsert('contextDocs', {
          ...doc,
          suggestions: [
            { id: uid('sug'), author: name, createdAt: new Date().toISOString(), beforeText: item.body ?? '', afterText: overrideText, reason: `Overrode AI delegate ruling: ${item.aiMeta?.questionPrompt ?? item.title}`, status: 'pending' as const },
            ...doc.suggestions,
          ],
        })
      );
    }

    const changes = await commit(ctx, out, origin);
    let resume;
    if (item.threadId || item.taskId) {
      resume = await resumeAgent(ctx, {
        threadId: item.threadId,
        taskId: item.taskId,
        actorId: me,
        prompt: `${name} overrode the earlier AI delegate answer ("${item.body ?? ''}"). New binding ruling:\n${overrideText}\nAdjust your work accordingly.`,
        origin,
      });
    }
    return c.json({ changes, resume });
  });

  /** "Let my AI answer" a question waiting on you. Uses your configured delegate model and account. */
  app.post('/inbox/:id/ai-answer', async (c) => {
    const item = (await ctx.store.get('inbox', c.req.param('id'))) as InboxItem | undefined;
    if (!item || item.kind !== 'question' || !item.threadId || !item.messageId) return c.json({ error: 'Question not found' }, 404);
    const body = z.object({ author }).safeParse((await json(c)) ?? {});
    const me = await actorId(ctx, c, body.success ? body.data.author.memberId : undefined);
    if (me !== item.recipientId && me !== (await ownerMemberId(ctx))) return c.json({ error: 'This question is waiting on someone else' }, 403);
    const thread = await ctx.store.get('threads', item.threadId);
    const q = thread?.messages.find((m) => m.id === item.messageId)?.question;
    if (!thread || !q) return c.json({ error: 'Question not found' }, 404);
    const prefs = await prefsFor(ctx, me);
    const delegateRunner = prefs.autoAnswer.delegateRunnerId ?? thread.runnerId;
    const answer = await aiAnswer(ctx, q, {
      runnerId: delegateRunner,
      reasoning: prefs.autoAnswer.delegateReasoning,
      memberId: me,
      projectId: thread.projectId,
    });
    if (!answer) return c.json({ error: 'The AI could not answer this one. Connect an AI account in Setup guide, or answer it yourself.' }, 422);
    const { optionId, text, matchedRule, rationale, delegateModel } = answer;
    const res = await answerQuestion(ctx, {
      threadId: thread.id,
      messageId: item.messageId,
      actorId: me,
      optionId,
      text,
      byAi: true,
      aiMeta: { delegateModel, matchedRule, rationale },
      origin: c.req.header('x-strata-client'),
    });
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json({ changes: res.changes, resume: res.resume });
  });

  /** Every answer an AI gave on someone's behalf (AI Briefing trace). */
  app.get('/inbox/ai-log', async (c) => {
    const me = await actorId(ctx, c);
    const owner = me === (await ownerMemberId(ctx));
    const items = (await ctx.store.all('inbox')).filter((i) => i.aiAnswer && (owner || i.recipientId === me));
    return c.json({ items });
  });

  app.get('/inbox/prefs', async (c) => {
    const me = await actorId(ctx, c);
    return c.json({ prefs: await prefsFor(ctx, me), team: { askBeforeResume: await teamAskBeforeResume(ctx) }, isOwner: me === (await ownerMemberId(ctx)) });
  });

  app.put('/inbox/prefs', async (c) => {
    const body = z
      .object({
        askBeforeResume: z.enum(['team', 'always', 'never']).optional(),
        autoAnswer: z
          .object({
            enabled: z.boolean().optional(),
            rules: z.string().max(4000).optional(),
            delegateRunnerId: z.enum(['claude-opus', 'codex', 'gemini', 'fable']).optional(),
            delegateReasoning: z.enum(['low', 'medium', 'high', 'max']).optional(),
            autoApprove: z.array(z.enum(['naming', 'tests', 'ui-polish', 'docs', 'tooling'])).optional(),
            escalate: z.array(z.enum(['schema', 'auth-security', 'api-breaking', 'billing', 'scope'])).optional(),
            handleTeammateQuestions: z.boolean().optional(),
          })
          .passthrough()
          .optional(),
        emailDigest: z.enum(['off', 'immediate', 'daily']).optional(),
        digestHourUtc: z.number().int().min(0).max(23).optional(),
        slackChannel: z.string().max(120).optional(),
      })
      .passthrough()
      .safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Invalid preferences' }, 400);
    const me = await actorId(ctx, c);
    const cur = await prefsFor(ctx, me);
    const prefs: InboxPrefs = {
      ...cur,
      ...(body.data.askBeforeResume ? { askBeforeResume: body.data.askBeforeResume } : {}),
      ...(body.data.autoAnswer ? { autoAnswer: { ...cur.autoAnswer, ...body.data.autoAnswer } } : {}),
      ...(body.data.emailDigest !== undefined ? { emailDigest: body.data.emailDigest } : {}),
      ...(body.data.digestHourUtc !== undefined ? { digestHourUtc: body.data.digestHourUtc } : {}),
      ...(body.data.slackChannel !== undefined ? { slackChannel: body.data.slackChannel } : {}),
    };
    await ctx.store.setSetting(`inboxPrefs:${me}`, prefs);
    return c.json({ prefs });
  });

  /** Team default for "Ask me before resuming". Owner only. */
  app.put('/inbox/team', async (c) => {
    const body = z.object({ askBeforeResume: z.boolean() }).safeParse(await json(c));
    if (!body.success) return c.json({ error: 'Invalid request' }, 400);
    if ((await actorId(ctx, c)) !== (await ownerMemberId(ctx))) return c.json({ error: 'Only the owner can change the team default' }, 403);
    await ctx.store.setSetting('inbox.askBeforeResume', body.data.askBeforeResume);
    return c.json({ team: body.data });
  });

  return app;
}
